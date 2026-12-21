const { test } = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../extension/quiz-core.js');
const S = require('../extension/sync.js');

// Supabase/PostgREST giả: tách nhóm theo header x-group-code, upsert merge-duplicates, updated_at tăng dần.
function fakeServer() {
  const rows = new Map(); let clock = 0; const log = [];
  const f = async (url, opts = {}) => {
    const u = new URL(url), h = opts.headers || {}, group = h['x-group-code'] || '';
    const json = (status, body, extra = {}) => ({ ok: status < 400, status, statusText: 'x', json: async () => body, headers: { get: k => extra[k.toLowerCase()] } });
    log.push(`${opts.method || 'GET'} ${u.pathname}`);
    if (!u.pathname.endsWith('/rest/v1/kho_items')) return json(404, { message: 'nope' });
    if ((opts.method || 'GET') === 'POST') {
      for (const r of JSON.parse(opts.body)) {
        if (r.group_code !== group || group.length < 8) return json(403, { code: '42501', message: 'new row violates row-level security policy' });
        const id = group + '|' + r.key, old = rows.get(id);
        rows.set(id, { ...(old || {}), ...r, updated_at: new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString() });
      }
      return json(201, null);
    }
    let list = [...rows.values()].filter(r => r.group_code === group && group.length >= 8);
    const gte = u.searchParams.get('updated_at'); if (gte) list = list.filter(r => r.updated_at >= gte.replace(/^gte\./, ''));
    const key = u.searchParams.get('key'); if (key?.startsWith('eq.')) list = list.filter(r => r.key === key.slice(3)); if (key?.startsWith('not.eq.')) list = list.filter(r => r.key !== key.slice(7));
    if (key?.startsWith('not.in.(')) { const skip = key.slice(8, -1).split(','); list = list.filter(r => !skip.includes(r.key)); }
    const total = list.length;
    list.sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.key.localeCompare(b.key));
    const off = +u.searchParams.get('offset') || 0, lim = +u.searchParams.get('limit') || 1000;
    return json(200, list.slice(off, off + lim).map(({ key, q, a, s, updated_at }) => ({ key, q, a, s, updated_at })), { 'content-range': `0-0/${total}` });
  };
  f.rows = rows; f.log = log;
  return f;
}
function client(initial = {}) {
  const db = { raw: initial.raw || {}, bank: initial.bank || {}, answers: initial.answers || {}, deleted: initial.deleted || {}, bits: initial.bits || {}, state: {} };
  return {
    db,
    getState: async () => db.state, setState: async s => { db.state = s; },
    read: async () => JSON.parse(JSON.stringify({ raw: db.raw, bank: db.bank, answers: db.answers, deleted: db.deleted, bits: db.bits })),
    apply: async ({ newRaw, newAnswers, newDeleted = {}, newBits = {} }) => { db.raw = Q.rawBankFrom(db.raw, newRaw); Object.assign(db.answers, newAnswers); Object.assign(db.deleted, newDeleted); Object.assign(db.bits, newBits); }
  };
}
const cfg = (g = 'nhom-ca-lop-01') => ({ enabled: true, url: 'https://abc.supabase.co', anonKey: 'anon', group: g });
const SRC = 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31&mode=BASIC';
const mcq = id => ({ type: 'multiplechoice', questionId: id, question: 'Câu ' + id, options: ['a', 'b'], selectionMode: 'single', sourceUrl: SRC });
const keyOf = id => Q.keyOf(mcq(id));

test('a new client receives questions and answers, and a second run changes nothing', async () => {
  const srv = fakeServer(), A = client({ raw: Q.rawBankFrom({}, [mcq('1'), mcq('2')]), answers: { [keyOf('1')]: { value: { choices: ['a'] }, by: 'gemini', rev: 1, at: '2026-01-01T00:00:00Z' } } }), B = client();
  const r1 = await S.run(cfg(), A, srv);
  assert.equal(r1.pushed, 2);
  const r2 = await S.run(cfg(), B, srv);
  assert.equal(r2.newQuestions, 2);
  assert.equal(r2.newAnswers, 1);
  assert.deepEqual(B.db.answers[keyOf('1')].value, { choices: ['a'] });
  assert.equal(r2.pushed, 0);
  assert.equal((await S.run(cfg(), A, srv)).pushed, 0);
  assert.equal((await S.run(cfg(), B, srv)).pushed, 0);
});

test('lock, unlock and delete propagate by revision', async () => {
  const srv = fakeServer(), key = keyOf('1');
  const A = client({ raw: Q.rawBankFrom({}, [mcq('1')]), answers: { [key]: { value: { choices: ['a'] }, by: 'user', rev: 1, at: '2026-01-01T00:00:00Z' } } }), B = client();
  await S.run(cfg(), A, srv); await S.run(cfg(), B, srv);
  B.db.answers[key] = { ...B.db.answers[key], locked: true, lockedAt: '2026-01-02T00:00:00Z', rev: 2 };
  await S.run(cfg(), B, srv); await S.run(cfg(), A, srv);
  assert.equal(A.db.answers[key].locked, true);
  A.db.answers[key] = { ...A.db.answers[key], locked: false, rev: 3 };
  await S.run(cfg(), A, srv); await S.run(cfg(), B, srv);
  assert.equal(B.db.answers[key].locked, false, 'unlock wins because its revision is higher');
  B.db.answers[key] = { deleted: true, rev: 4, at: '2026-01-03T00:00:00Z' };
  await S.run(cfg(), B, srv); await S.run(cfg(), A, srv);
  assert.equal(A.db.answers[key].deleted, true);
});

test('an older edit cannot overwrite a newer locked answer', () => {
  const locked = { value: 1, locked: true, rev: 5, at: '2026-01-02T00:00:00Z' }, stale = { value: 2, rev: 3, at: '2026-02-01T00:00:00Z' };
  assert.equal(S.mergeAnswer(stale, locked), locked);
  assert.equal(S.mergeAnswer(locked, stale), locked);
  assert.equal(S.mergeAnswer({ rev: 2, locked: false, at: '2026-03-01T00:00:00Z' }, { rev: 2, locked: true, at: '2026-01-01T00:00:00Z' }).locked, true, 'same revision: locked wins');
  const provenWrongUnlocked = { value: { blanks: ['130'] }, rev: 5, locked: false, verify: { verdict: 'proven_wrong', confidence: 100 }, at: '2026-03-01T00:00:00Z' };
  const staleLockedSameVal = { value: { blanks: ['130'] }, rev: 5, locked: true, provenBy: 'math', at: '2026-03-01T00:00:00Z' };
  assert.equal(S.mergeAnswer(staleLockedSameVal, provenWrongUnlocked).locked, false, 'same revision & same value: proven_wrong unlock must beat stale locked');
  assert.equal(S.mergeAnswer(provenWrongUnlocked, staleLockedSameVal).locked, false, 'same revision & same value (symmetric): proven_wrong unlock must win');
});

test('server-verified answers are shared but never echoed back as user answers', async () => {
  const srv = fakeServer(), key = keyOf('9');
  const verified = { ...mcq('9'), answer: 'a', answerStatus: 'verified', correctAnswers: ['a'] };
  const A = client({ bank: Q.bankFrom({}, [verified]) }), B = client();
  await S.run(cfg(), A, srv); await S.run(cfg(), B, srv);
  assert.deepEqual(B.db.answers[key], { value: { choices: ['a'] }, by: 'server', locked: true, rev: 0, at: B.db.answers[key].at });
  assert.equal((await S.run(cfg(), B, srv)).pushed, 0);
  const row = srv.rows.get('nhom-ca-lop-01|' + key);
  assert.equal(row.a ?? null, null);
  assert.deepEqual(row.s, { choices: ['a'] });
});

test('groups are isolated and a wrong group code is rejected', async () => {
  const srv = fakeServer();
  await S.run(cfg('nhom-aaaaaaaa'), client({ raw: Q.rawBankFrom({}, [mcq('1')]) }), srv);
  const other = client(); const r = await S.run(cfg('nhom-bbbbbbbb'), other, srv);
  assert.equal(r.pulled, 0);
  await assert.rejects(S.run({ ...cfg(), group: 'ngan' }, client(), srv), /Mã nhóm/);
  await assert.rejects(S.run({ ...cfg(), url: 'http://evil.example' }, client(), srv), /Project URL/);
});

test('check reports RLS and missing-table problems clearly', async () => {
  const srv = fakeServer();
  assert.equal(await S.check(cfg(), srv), true);
  const forbidden = async () => ({ ok: false, status: 403, statusText: '', json: async () => ({ code: '42501', message: 'violates row-level security' }) });
  await assert.rejects(S.check(cfg(), forbidden), /RLS/);
  const noTable = async () => ({ ok: false, status: 404, statusText: '', json: async () => ({ code: 'PGRST205', message: "Could not find the table 'public.kho_items' in the schema cache" }) });
  await assert.rejects(S.check(cfg(), noTable), /Chưa có bảng kho_items/);
});

test('pulling many rows pages through the server', async () => {
  const srv = fakeServer(), many = Array.from({ length: 1200 }, (_, i) => mcq(String(i)));
  await S.run(cfg(), client({ raw: Q.rawBankFrom({}, many) }), srv);
  const B = client(); const r = await S.run(cfg(), B, srv);
  assert.equal(r.pulled, 1200);
  assert.equal(Object.keys(B.db.raw).length, 1200);
});

test('new publishable keys are sent only as apikey; legacy JWT keys also as Authorization', async () => {
  const run = async key => {
    const seen = [];
    await S.run({ ...cfg(), anonKey: key }, client(), async (url, opts) => { seen.push(opts.headers); return { ok: true, status: 200, json: async () => [], headers: { get: () => null } }; });
    return seen;
  };
  const modern = await run('sb_publishable_abc'), legacy = await run('eyJhbGciOi.x.y');
  assert.ok(modern.length >= 2 && modern.every(h => h.authorization === undefined && h.apikey === 'sb_publishable_abc'));
  assert.ok(legacy.every(h => h.authorization === 'Bearer eyJhbGciOi.x.y'));
});

test('the result reports how many questions the group has, so a wrong group code is obvious', async () => {
  const srv = fakeServer();
  const mine = await S.run(cfg('nhom-aaaaaaaa'), client({ raw: Q.rawBankFrom({}, [mcq('1'), mcq('2'), mcq('3')]) }), srv);
  assert.equal(mine.total, 3);
  await S.check(cfg('nhom-bbbbbbbb'), srv);  // dòng thăm dò không được tính
  const other = await S.run(cfg('nhom-bbbbbbbb'), client(), srv);
  assert.equal(other.total, 0);
  assert.equal(other.pulled, 0, 'the probe row is not counted as pulled');
});

test('deleting a question propagates to the group, keeps its data, and can be restored', async () => {
  const srv = fakeServer(), key1 = keyOf('1');
  const A = client({ raw: Q.rawBankFrom({}, [mcq('1'), mcq('2')]) }), B = client();
  await S.run(cfg(), A, srv); await S.run(cfg(), B, srv);
  A.db.deleted = S.nextDeleted(A.db.deleted, [key1], true);
  const r = await S.run(cfg(), A, srv);
  assert.equal(r.pushed, 1);
  const row = srv.rows.get('nhom-ca-lop-01|' + key1);
  assert.equal(row.q.deleted, true);
  assert.equal(row.q.question, 'Câu 1', 'the question text is kept so it can be restored');
  await S.run(cfg(), B, srv);
  assert.equal(B.db.deleted[key1].deleted, true);
  assert.equal(Object.keys(B.db.raw).length, 2, 'data is hidden by the flag, not removed');
  assert.equal((await S.run(cfg(), B, srv)).pushed, 0, 'no echo back');
  B.db.deleted = S.nextDeleted(B.db.deleted, [key1], false);   // B khôi phục
  await S.run(cfg(), B, srv); await S.run(cfg(), A, srv);
  assert.equal(A.db.deleted[key1].deleted, false);
  assert.equal(A.db.deleted[key1].drev, 2);
});

test('a client that never saw a deleted question receives it as already deleted', async () => {
  const srv = fakeServer(), A = client({ raw: Q.rawBankFrom({}, [mcq('5')]) }), C = client();
  A.db.deleted = S.nextDeleted({}, [keyOf('5')], true);
  await S.run(cfg(), A, srv); await S.run(cfg(), C, srv);
  assert.equal(C.db.deleted[keyOf('5')].deleted, true);
  assert.equal(C.db.raw[keyOf('5')].deleted, undefined, 'the flag is not copied into the question itself');
});

test('switching the group code starts over, so everything is pushed to the new group', async () => {
  const srv = fakeServer();
  const A = client({ raw: Q.rawBankFrom({}, [mcq('1'), mcq('2'), mcq('3')]), answers: { [keyOf('1')]: { value: { choices: ['a'] }, by: 'user', rev: 1, at: '2026-01-01T00:00:00Z' } } });
  assert.equal((await S.run(cfg('nhom-aaaaaaaa'), A, srv)).pushed, 3);
  assert.equal((await S.run(cfg('nhom-aaaaaaaa'), A, srv)).pushed, 0);
  const moved = await S.run(cfg('nhom-bbbbbbbb'), A, srv);   // cùng máy, đổi sang nhóm khác
  assert.equal(moved.pushed, 3, 'the new group receives all questions');
  assert.equal(moved.total, 3);
  assert.equal(srv.rows.get('nhom-bbbbbbbb|' + keyOf('1')).a.value.choices[0], 'a', 'and the answers');
  assert.equal((await S.run(cfg('nhom-bbbbbbbb'), A, srv)).pushed, 0);
});

test('topic names are shared with the group, never overwrite existing names, and are not counted as questions', async () => {
  const srv = fakeServer();
  const A = client({ raw: Q.rawBankFrom({}, [mcq('1')]), bits: { 'learning2ne1.com:31': 'Tổng quan', 'learning2ne1.com:34': 'Xử lý dữ liệu' } });
  const B = client({ bits: { 'learning2ne1.com:34': 'TÊN RIÊNG CỦA B' } });
  const r = await S.run(cfg(), A, srv);
  assert.equal(r.total, 1, 'the names row is not a question');
  await S.run(cfg(), B, srv);
  assert.equal(B.db.bits['learning2ne1.com:31'], 'Tổng quan', 'B learns the missing name');
  assert.equal(B.db.bits['learning2ne1.com:34'], 'TÊN RIÊNG CỦA B', 'B keeps its own name');
  const posts = () => srv.log.filter(l => l.startsWith('POST')).length;
  await S.run(cfg(), A, srv); await S.run(cfg(), B, srv);   // hội tụ
  const settled = posts();
  for (let i = 0; i < 3; i++) { await S.run(cfg(), A, srv); await S.run(cfg(), B, srv); }
  assert.equal(posts(), settled, 'two clients with different names for one key do not ping-pong');
  assert.deepEqual(srv.rows.get('nhom-ca-lop-01|__bits__').q.bits['learning2ne1.com:31'], 'Tổng quan');
});

test('cleanTopic collapses the duplicated text of the results table cell', () => {
  assert.equal(Q.cleanTopic('Tổng quan Tổng quan'), 'Tổng quan');
  assert.equal(Q.cleanTopic('  Xử   lý dữ liệu '), 'Xử lý dữ liệu');
  assert.equal(Q.cleanTopic('Cấu trúc HTML & Semantic HTML Cấu trúc và nền tảng HTML5'), 'Cấu trúc HTML & Semantic HTML Cấu trúc và nền tảng HTML5');
});

test('TOTP 40s invite code rotates every 40s, redeems within window, supports numeric group codes, and expires after 40s', async () => {
  const srv = fakeServer();
  assert.equal(S.TOTP_STEP_SEC, 40, 'TOTP step must be 40 seconds');
  const t0 = 1700000015000; // 15s into a 40s window (step = 42500000, remainingSec = 25)
  const ownerCfg = cfg('5829140376');
  const info1 = await S.publishInvite(ownerCfg, t0, '', srv);
  assert.match(info1.code, /^\d{6}$/, 'generates a 6-digit TOTP code');
  assert.equal(info1.stepSec, 40);
  assert.equal(info1.remainingSec, 25);

  // Member redeems within the 40s window (even with spaces)
  const formatted = info1.code.slice(0, 3) + ' ' + info1.code.slice(3);
  const joined = await S.redeemInvite({ url: ownerCfg.url, anonKey: ownerCfg.anonKey }, formatted, t0 + 20000, srv);
  assert.equal(joined.group, '5829140376');

  // Direct numeric group code (with spaces) also redeems cleanly
  const directJoined = await S.redeemInvite({ url: ownerCfg.url, anonKey: ownerCfg.anonKey }, '5829 140 376', t0 + 20000, srv);
  assert.equal(directJoined.group, '5829140376');
  assert.equal(directJoined.mode, 'direct');

  // After 40s window + 5s grace expires, old code is rejected
  await assert.rejects(
    () => S.redeemInvite({ url: ownerCfg.url, anonKey: ownerCfg.anonKey }, info1.code, t0 + 40000, srv),
    /hết hạn/i
  );

  // Next 40s window generates a new code and revokes the previous slot
  const info2 = await S.publishInvite(ownerCfg, t0 + 40000, info1.code, srv);
  assert.notEqual(info2.code, info1.code, 'next 40s window rotates to a fresh 6-digit code');
  await assert.rejects(
    () => S.redeemInvite({ url: ownerCfg.url, anonKey: ownerCfg.anonKey }, info1.code, t0 + 20000, srv),
    /không đúng|hết hạn/i
  );
});

// ---------- (#23) Supabase Realtime WebSocket Client Tests ----------
function createFakeWebSocketClass() {
  const sockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.OPEN = 1;
      this.CLOSED = 3;
      this.readyState = 0;
      this.sent = [];
      this.closedWith = null;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      sockets.push(this);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close(code = 1000, reason = '') {
      this.readyState = this.CLOSED;
      this.closedWith = { code, reason };
      if (typeof this.onclose === 'function') this.onclose({ code, reason });
    }
    emitOpen() {
      this.readyState = this.OPEN;
      if (typeof this.onopen === 'function') this.onopen({});
    }
    emitMessage(obj) {
      if (typeof this.onmessage === 'function') this.onmessage({ data: JSON.stringify(obj) });
    }
    emitDrop() {
      this.readyState = this.CLOSED;
      if (typeof this.onclose === 'function') this.onclose({ code: 1006, reason: 'network drop' });
    }
  }
  FakeWebSocket.sockets = sockets;
  return FakeWebSocket;
}

test('(#23) connectRealtime gracefully falls back when WebSocket is unavailable or sync is disabled', () => {
  const noWs = S.connectRealtime(cfg(), () => {}, { WebSocket: null });
  assert.equal(noWs.connected, false);
  assert.equal(noWs.status, 'unavailable');
  assert.doesNotThrow(() => noWs.disconnect());

  const disabled = S.connectRealtime({ ...cfg(), enabled: false }, () => {}, { WebSocket: createFakeWebSocketClass() });
  assert.equal(disabled.connected, false);
  assert.equal(disabled.status, 'disabled');
  assert.doesNotThrow(() => disabled.disconnect());
});

test('(#23) connectRealtime joins kho_items filtered by group_code, forwards postgres_changes, heartbeats, reconnects with backoff, and disconnects cleanly', () => {
  const FakeWS = createFakeWebSocketClass();
  const events = [];
  const statuses = [];
  const timeouts = [];
  const intervals = [];
  let nextTimerId = 1;

  const handle = S.connectRealtime(cfg('nhom-realtime-01'), ev => events.push(ev), {
    WebSocket: FakeWS,
    heartbeatMs: 25000,
    baseDelayMs: 100,
    maxDelayMs: 500,
    jitter: false,
    onStatus: (st, detail) => statuses.push({ st, detail }),
    setTimeout: (fn, ms) => { const id = nextTimerId++; timeouts.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: id => { const t = timeouts.find(x => x.id === id); if (t) t.cleared = true; },
    setInterval: (fn, ms) => { const id = nextTimerId++; intervals.push({ id, fn, ms, cleared: false }); return id; },
    clearInterval: id => { const t = intervals.find(x => x.id === id); if (t) t.cleared = true; }
  });

  assert.equal(FakeWS.sockets.length, 1);
  const ws1 = FakeWS.sockets[0];
  assert.equal(ws1.url, 'wss://abc.supabase.co/realtime/v1/websocket?apikey=anon&vsn=1.0.0');

  // Open socket -> sends phx_join with postgres_changes filter on group_code
  ws1.emitOpen();
  assert.equal(ws1.sent.length, 1);
  const join = ws1.sent[0];
  assert.equal(join.event, 'phx_join');
  assert.equal(join.topic, 'realtime:public:kho_items:nhom-realtime-01');
  assert.deepEqual(join.payload.config.postgres_changes, [{
    event: '*',
    schema: 'public',
    table: 'kho_items',
    filter: 'group_code=eq.nhom-realtime-01'
  }]);

  // Phoenix join reply ok marks handle connected
  ws1.emitMessage({ topic: join.topic, event: 'phx_reply', payload: { status: 'ok', response: {} }, ref: join.ref });
  assert.equal(handle.connected, true);
  assert.equal(handle.status, 'connected');

  // Heartbeat scheduled at 25s and sends phoenix heartbeat packet
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 25000);
  intervals[0].fn();
  assert.equal(ws1.sent[1].topic, 'phoenix');
  assert.equal(ws1.sent[1].event, 'heartbeat');

  // Matching group postgres_changes event is forwarded; other group is ignored
  ws1.emitMessage({
    topic: join.topic,
    event: 'postgres_changes',
    payload: {
      data: {
        type: 'UPDATE',
        table: 'kho_items',
        schema: 'public',
        record: { group_code: 'nhom-realtime-01', key: 'site:x:id:7', a: { value: { choices: ['A'] }, rev: 2 } }
      }
    }
  });
  ws1.emitMessage({
    topic: join.topic,
    event: 'postgres_changes',
    payload: {
      data: {
        type: 'UPDATE',
        table: 'kho_items',
        schema: 'public',
        record: { group_code: 'nhom-khac-9999', key: 'site:x:id:8' }
      }
    }
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'UPDATE');
  assert.equal(events[0].key, 'site:x:id:7');

  // Unexpected drop schedules exponential backoff: 100ms -> 200ms -> 400ms
  ws1.emitDrop();
  assert.equal(handle.connected, false);
  assert.equal(handle.status, 'reconnecting');
  assert.equal(intervals[0].cleared, true, 'heartbeat stopped on close');
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 100);

  timeouts[0].fn();
  assert.equal(FakeWS.sockets.length, 2);
  FakeWS.sockets[1].emitDrop();
  assert.equal(timeouts.length, 2);
  assert.equal(timeouts[1].ms, 200);

  timeouts[1].fn();
  assert.equal(FakeWS.sockets.length, 3);
  FakeWS.sockets[2].emitDrop();
  assert.equal(timeouts.length, 3);
  assert.equal(timeouts[2].ms, 400);

  // Successful reconnect opens ws4 and resets backoff
  timeouts[2].fn();
  const ws4 = FakeWS.sockets[3];
  ws4.emitOpen();
  ws4.emitMessage({ topic: join.topic, event: 'phx_reply', payload: { status: 'ok' }, ref: ws4.sent[0].ref });
  assert.equal(handle.connected, true);

  // Clean disconnect sends phx_leave, closes socket, clears heartbeat, and does not reconnect
  handle.disconnect();
  assert.equal(handle.connected, false);
  assert.equal(handle.status, 'closed');
  assert.equal(ws4.sent.some(m => m.event === 'phx_leave'), true);
  assert.equal(ws4.closedWith?.code, 1000);
  assert.equal(timeouts.length, 3, 'no reconnect scheduled after manual disconnect');
});

test('(#23) connectRealtime caps repeated initial WebSocket handshake failures and switches to HTTP fallback', () => {
  const FakeWS = createFakeWebSocketClass();
  const statuses = [];
  const timeouts = [];
  let nextTimerId = 1;

  const handle = S.connectRealtime(cfg('nhom-realtime-02'), () => {}, {
    WebSocket: FakeWS,
    baseDelayMs: 100,
    maxDelayMs: 500,
    maxInitialFailures: 2,
    jitter: false,
    onStatus: (st, detail) => statuses.push({ st, detail }),
    setTimeout: (fn, ms) => { const id = nextTimerId++; timeouts.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: id => { const t = timeouts.find(x => x.id === id); if (t) t.cleared = true; },
    setInterval: () => 999,
    clearInterval: () => {}
  });

  FakeWS.sockets[0].emitDrop();
  assert.equal(handle.status, 'reconnecting');
  assert.equal(timeouts.length, 1);

  timeouts[0].fn();
  FakeWS.sockets[1].emitDrop();
  assert.equal(handle.status, 'reconnecting');
  assert.equal(timeouts.length, 2);

  timeouts[1].fn();
  FakeWS.sockets[2].emitDrop();
  assert.equal(handle.status, 'fallback');
  assert.equal(timeouts.length, 2, 'must stop scheduling infinite reconnects after initial handshake failures');
});

// ---------- (#30) Health Check Tests ----------
test('(#30) healthCheck reports reachable Supabase stats, outbox pending, and errors/warnings', async () => {
  const srv = fakeServer();
  const c = client({ raw: Q.rawBankFrom({}, [mcq('1'), mcq('2')]) });
  await S.run(cfg(), c, srv);

  const healthy = await S.healthCheck(cfg(), {
    getState: c.getState,
    listOutbox: async () => []
  }, srv);
  assert.equal(healthy.ok, true);
  assert.equal(healthy.supabaseReachable, true);
  assert.equal(healthy.tableCount, 2);
  assert.equal(typeof healthy.latencyMs, 'number');
  assert.ok(healthy.lastSyncAt);
  assert.equal(healthy.outboxPending, 0);
  assert.deepEqual(healthy.warnings, []);

  // Outbox items surface as a warning while connection remains healthy
  const withOutbox = await S.healthCheck(cfg(), {
    getState: c.getState,
    listOutbox: async () => [{ id: 'out_1' }, { id: 'out_2' }]
  }, srv);
  assert.equal(withOutbox.ok, true);
  assert.equal(withOutbox.outboxPending, 2);
  assert.ok(withOutbox.warnings.some(w => /2/.test(w)));

  // RLS failure reports supabaseReachable=false and clear warning
  const rlsFail = await S.healthCheck(cfg(), c, async () => ({
    ok: false,
    status: 403,
    statusText: 'Forbidden',
    json: async () => ({ code: '42501', message: 'violates row-level security' })
  }));
  assert.equal(rlsFail.ok, false);
  assert.equal(rlsFail.supabaseReachable, false);
  assert.ok(rlsFail.warnings.some(w => /RLS/.test(w)));

  // Disabled sync reports ok=false with warning and no network crash
  const off = await S.healthCheck({ enabled: false }, c, async () => { throw new Error('should not fetch'); });
  assert.equal(off.ok, false);
  assert.equal(off.supabaseReachable, false);
  assert.ok(off.warnings.some(w => /Chưa bật đồng bộ/.test(w)));
});

// ---------- (v3.0.0) Team Collab Metadata, Role/Freeze, Share URL & Delta Patch Tests ----------
test('(v3.0.0) canEdit enforces viewer role and golden freeze while allowing owner edits', () => {
  assert.equal(S.canEdit({ role: 'member' }, { frozen: false }), true);
  assert.equal(S.canEdit({ role: 'viewer' }, { frozen: false }), false);
  assert.equal(S.canEdit({ role: 'member' }, { frozen: true }), false);
  assert.equal(S.canEdit({ role: 'owner' }, { frozen: true }), true);
  assert.equal(S.canEdit({}, null), true);
});

test('(v3.0.0) createReadOnlyShareUrl encodes viewer flag safely without leaking secrets', () => {
  const url = S.createReadOnlyShareUrl('https://stirring-bunny-ef3ca8.netlify.app/#old=1', {
    group: 'nhom-ca-lop-01',
    anonKey: 'sb_publishable_secret_should_not_appear',
    label: 'Lop K72'
  });
  assert.equal(url, 'https://stirring-bunny-ef3ca8.netlify.app/#join=nhom-ca-lop-01&role=viewer&label=Lop%20K72');
  assert.equal(url.includes('anonKey'), false);
  assert.equal(url.includes('sb_publishable'), false);

  const parsed = S.parseShareParams(url);
  assert.equal(parsed.join, 'nhom-ca-lop-01');
  assert.equal(parsed.role, 'viewer');
  assert.equal(parsed.readonly, true);
  assert.equal(parsed.label, 'Lop K72');
});

test('(v3.0.0) META_KEY (__meta__) syncs team collaboration metadata safely and blocks viewer/frozen pushes', async () => {
  assert.equal(S.META_KEY, '__meta__');
  const srv = fakeServer();
  const makeCollabClient = (initial = {}) => {
    const db = {
      raw: initial.raw || {},
      bank: initial.bank || {},
      answers: initial.answers || {},
      deleted: initial.deleted || {},
      bits: initial.bits || {},
      docs: initial.docs || [],
      attempts: initial.attempts || [],
      meta: initial.meta || null,
      state: {}
    };
    return {
      db,
      getState: async () => db.state,
      setState: async s => { db.state = s; },
      read: async () => JSON.parse(JSON.stringify({
        raw: db.raw, bank: db.bank, answers: db.answers, deleted: db.deleted,
        bits: db.bits, docs: db.docs, attempts: db.attempts, meta: db.meta
      })),
      apply: async ({ newRaw, newAnswers, newDeleted = {}, newBits = {}, newMeta }) => {
        db.raw = Q.rawBankFrom(db.raw, newRaw);
        Object.assign(db.answers, newAnswers);
        Object.assign(db.deleted, newDeleted);
        Object.assign(db.bits, newBits);
        if (newMeta !== undefined) db.meta = newMeta;
      }
    };
  };

  const owner = makeCollabClient({
    raw: Q.rawBankFrom({}, [mcq('1')]),
    meta: {
      frozen: true,
      frozenBy: 'TruongNhom',
      frozenAt: '2026-12-05T10:00:00Z',
      frozenRev: 1,
      assignments: { [keyOf('1')]: { assignee: 'An', by: 'TruongNhom', at: '2026-12-05T09:50:00Z' } },
      comments: { [keyOf('1')]: [{ id: 'c1', by: 'An', text: 'Da kiem tra slide 12', at: '2026-12-05T09:55:00Z' }] },
      votes: { [keyOf('1')]: { An: { value: 'up', at: '2026-12-05T09:56:00Z' } } },
      activity: [{ id: 'a1', by: 'TruongNhom', action: 'freeze', key: '', at: '2026-12-05T10:00:00Z' }]
    }
  });
  const ownerRes = await S.run({ ...cfg(), role: 'owner' }, owner, srv);
  assert.equal(ownerRes.pushed, 1);
  assert.equal(ownerRes.total, 1, '__meta__ is not counted as a question');
  assert.ok(srv.rows.get('nhom-ca-lop-01|__meta__')?.q?.meta?.frozen);

  // Regular member tries to push a new question while Kho is frozen -> pulls meta & questions, pushes 0
  const member = makeCollabClient({ raw: Q.rawBankFrom({}, [mcq('2')]) });
  const memberRes = await S.run({ ...cfg(), role: 'member' }, member, srv);
  assert.equal(memberRes.newQuestions, 1);
  assert.equal(memberRes.pushed, 0, 'member push blocked when frozen');
  assert.equal(memberRes.readOnly, true);
  assert.equal(memberRes.frozen, true);
  assert.equal(member.db.meta.frozen, true);
  assert.equal(member.db.meta.comments[keyOf('1')][0].text, 'Da kiem tra slide 12');

  // Viewer cannot push even when unfrozen
  const viewer = makeCollabClient({ raw: Q.rawBankFrom({}, [mcq('3')]) });
  const viewerRes = await S.run({ ...cfg('nhom-viewer-0001'), role: 'viewer' }, viewer, srv);
  assert.equal(viewerRes.pushed, 0);
  assert.equal(viewerRes.readOnly, true);
});

test('(v3.0.0) exportDeltaPatch and applyDeltaPatch filter by timestamp and merge added/updated/skipped cleanly', () => {
  const q1 = { ...mcq('1'), createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
  const q2 = { ...mcq('2'), createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' };
  const sourceState = {
    group: 'nhom-ca-lop-01',
    raw: Q.rawBankFrom({}, [q1, q2]),
    answers: {
      [keyOf('1')]: { value: { choices: ['a'] }, by: 'user', rev: 1, at: '2026-01-01T00:00:00Z' },
      [keyOf('2')]: { value: { choices: ['b'] }, by: 'user', rev: 3, locked: true, at: '2026-06-01T00:00:00Z' }
    },
    deleted: {},
    bits: { 'learning2ne1.com:31': 'Tong quan' },
    docs: [{ id: 'doc1', title: 'Slide 1', rev: 2, updatedAt: '2026-06-01T00:00:00Z' }],
    attempts: [{ id: 'att1', score: 80, at: '2026-06-01T00:00:00Z' }],
    meta: { frozen: false, frozenRev: 0, comments: { [keyOf('2')]: [{ id: 'cm1', by: 'A', text: 'OK', at: '2026-06-01T00:00:00Z' }] } }
  };

  const patch = S.exportDeltaPatch('2026-05-01T00:00:00Z', sourceState);
  assert.equal(patch.format, 'quizmaster-delta-patch');
  assert.equal(patch.questions.length, 1, 'only q2 updated after sinceIso');
  assert.equal(Object.keys(patch.answers).length, 1);
  assert.equal(patch.docs.length, 1);
  assert.equal(patch.attempts.length, 1);

  const targetState = {
    raw: Q.rawBankFrom({}, [q1]),
    answers: {
      [keyOf('2')]: { value: { choices: ['a'] }, by: 'gemini', rev: 1, at: '2026-02-01T00:00:00Z' }
    },
    bits: {}
  };

  const res1 = S.applyDeltaPatch(patch, targetState);
  assert.ok(res1.added >= 4); // q2 + bit + doc1 + att1
  assert.ok(res1.updated >= 2); // answer rev 3 > rev 1 + meta
  assert.deepEqual(res1.state.answers[keyOf('2')].value.choices, ['b']);
  assert.equal(res1.state.bits['learning2ne1.com:31'], 'Tong quan');

  // Re-applying identical patch skips everything cleanly
  const res2 = S.applyDeltaPatch(patch, res1.state);
  assert.equal(res2.added, 0);
  assert.equal(res2.updated, 0);
  assert.ok(res2.skipped >= 5);

  assert.throws(() => S.applyDeltaPatch({ format: 'wrong' }, {}), /không hợp lệ/i);
});

const TSRC = 'https://test.learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31&mode=BASIC';
const tq = id => ({ ...mcq(id), sourceUrl: TSRC });

test('Trang test goes to its own "-test" group and never into the real group', async () => {
  const srv = fakeServer(), A = client({ raw: Q.rawBankFrom({}, [mcq('1'), tq('9')]) }), real = client(), tst = client();
  await S.run(cfg(), A, srv);
  const groups = k => [...srv.rows.values()].filter(r => r.key === k).map(r => r.group_code);
  assert.deepEqual(groups(Q.keyOf(mcq('1'))), ['nhom-ca-lop-01']);
  assert.deepEqual(groups(Q.keyOf(tq('9'))), ['nhom-ca-lop-01-test']);
  assert.equal((await S.run(cfg(), real, srv)).newQuestions, 1);              // nhóm thật chỉ nhận câu thật
  assert.equal(Object.keys(real.db.raw).some(k => k.startsWith('site:test.')), false);
  assert.equal((await S.run(cfg('nhom-ca-lop-01-test'), tst, srv)).newQuestions, 1); // nhóm test chỉ nhận câu test
  assert.deepEqual(Object.keys(tst.db.raw), [Q.keyOf(tq('9'))]);
  assert.equal((await S.run(cfg(), A, srv)).pushed, 0);                      // chạy lại không đẩy trùng
});

test('a test row already sitting in the real group is ignored on pull', async () => {
  const srv = fakeServer(), seed = client({ raw: Q.rawBankFrom({}, [tq('7')]) });
  await S.run(cfg('nhom-ca-lop-01-test'), seed, srv);
  for (const [id, r] of [...srv.rows]) srv.rows.set('nhom-ca-lop-01|' + r.key, { ...r, group_code: 'nhom-ca-lop-01' });
  const B = client();
  const r = await S.run(cfg(), B, srv);
  assert.equal(r.newQuestions, 0);
  assert.deepEqual(B.db.raw, {});
});

test('sync quarantines pre-v3.4.11 poisoned banner-80% attempts while keeping v2 80% and real 100% attempts', async () => {
  const srv = fakeServer();
  const attemptClient = (initial = {}) => {
    const db = { raw: initial.raw || {}, bank: initial.bank || {}, answers: initial.answers || {}, deleted: initial.deleted || {}, bits: initial.bits || {}, attempts: initial.attempts || [], state: {} };
    return {
      db,
      getState: async () => db.state,
      setState: async s => { db.state = s; },
      read: async () => JSON.parse(JSON.stringify({ raw: db.raw, bank: db.bank, answers: db.answers, deleted: db.deleted, bits: db.bits, attempts: db.attempts })),
      apply: async ({ newRaw, newAnswers, newDeleted = {}, newBits = {}, newAttempts = [] }) => {
        db.raw = Q.rawBankFrom(db.raw, newRaw);
        Object.assign(db.answers, newAnswers);
        Object.assign(db.deleted, newDeleted);
        Object.assign(db.bits, newBits);
        if (newAttempts.length) {
          const map = new Map(db.attempts.map(a => [a.id, a]));
          for (const a of newAttempts) if (a?.id) map.set(a.id, a);
          db.attempts = [...map.values()];
        }
      }
    };
  };

  const poisoned80 = { id: 'att-poisoned', topicKey: 'learning2ne1.com:31', scorePct: 80, correct: 8, total: 10, source: 'percent', at: '2026-12-11T07:32:29Z', items: [] };
  const valid100 = { id: 'att-real-100', topicKey: 'learning2ne1.com:31', scorePct: 100, correct: 10, total: 10, source: 'percent', at: '2026-12-11T07:30:00Z', items: [] };
  const validV2_80 = { id: 'att-v2-80', topicKey: 'learning2ne1.com:34', scorePct: 80, correct: 8, total: 10, source: 'percent', scoreParserVersion: 2, at: '2026-12-11T08:05:00Z', items: [] };

  // Seed Supabase __attempts__ with poisoned + clean records
  const seed = attemptClient({ raw: Q.rawBankFrom({}, [mcq('1')]) });
  await S.run(cfg(), seed, srv);
  const gRowKey = 'nhom-ca-lop-01|__attempts__';
  srv.rows.set(gRowKey, {
    group_code: 'nhom-ca-lop-01',
    key: '__attempts__',
    q: { attempts: [poisoned80, valid100, validV2_80] },
    a: null,
    s: null,
    updated_at: new Date().toISOString()
  });

  const peer = attemptClient({ attempts: [] });
  await S.run(cfg(), peer, srv);
  const peerIds = peer.db.attempts.map(a => a.id);
  assert.equal(peerIds.includes('att-poisoned'), false, 'poisoned banner-80% attempt must not be pulled');
  assert.equal(peerIds.includes('att-real-100'), true, 'real 100% attempt must be kept');
  assert.equal(peerIds.includes('att-v2-80'), true, 'v2 80% attempt must be kept');

  const pushedIds = (srv.rows.get(gRowKey)?.q?.attempts || []).map(a => a.id);
  assert.equal(pushedIds.includes('att-poisoned'), false, 'Supabase __attempts__ must scrub poisoned banner-80% attempts on sync');
  assert.deepEqual(pushedIds.sort(), ['att-real-100', 'att-v2-80'].sort());
});

test('attempts beyond the newest 500 move to the archive, are pushed as immutable chunks and reach other clients', async () => {
  const srv = fakeServer();
  const att = i => ({ id: 'att-' + i, at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), correct: 5, total: 10, scorePct: 50, topicKey: 'learning2ne1.com:31', items: [{ key: keyOf('1'), sig: 'mc:a', value: { choices: ['a'] }, type: 'multiplechoice' }] });
  const archClient = attempts => {
    const c = client({ raw: Q.rawBankFrom({}, [mcq('1')]) });
    c.db.attempts = attempts; c.db.archive = [];
    c.read = async () => JSON.parse(JSON.stringify({ raw: c.db.raw, bank: c.db.bank, answers: c.db.answers, deleted: c.db.deleted, bits: c.db.bits, attempts: c.db.attempts }));
    const baseApply = c.apply;
    c.apply = async p => { await baseApply(p); if (p.newAttempts?.length) { const m = new Map([...c.db.attempts, ...p.newAttempts].map(a => [a.id, a])); const sp = S.splitAttempts([...m.values()]); c.db.attempts = sp.active; c.db.archive = S.mergeArchive(c.db.archive, sp.overflow); } };
    c.readArchive = async () => c.db.archive;
    c.applyArchive = async (list, opts) => { c.db.archive = S.mergeArchive(c.db.archive, list, opts); };
    c.markArchivePushed = async ids => { const set = new Set(ids); c.db.archive = c.db.archive.map(a => (set.has(a.id) ? { ...a, _r: 1 } : a)); };
    return c;
  };
  const A = archClient(Array.from({ length: 800 }, (_, i) => att(i)));
  await S.run(cfg(), A, srv);
  assert.equal(A.db.archive.length, 300, 'the 300 oldest attempts are archived, not dropped');
  assert.equal(A.db.archive.filter(a => a._r).length, 250, 'only a full 250-attempt chunk is uploaded; the remaining 50 stay local');
  const archRows = [...srv.rows.values()].filter(r => r.key.startsWith(S.ARCH_PREFIX));
  assert.equal(archRows.length, 1);
  assert.equal(archRows[0].q.attempts.length, 250);
  assert.equal([...srv.rows.values()].find(r => r.key === '__attempts__').q.attempts.length, 500);

  const before = srv.rows.size;
  await S.run(cfg(), A, srv);
  assert.equal(srv.rows.size, before, 'a second run pushes no new archive chunk');

  const B = archClient([]);
  await S.run(cfg(), B, srv);
  assert.equal(B.db.attempts.length, 500);
  assert.equal(B.db.archive.length, 250, 'another client receives the uploaded chunk');
  assert.ok(B.db.archive.every(a => a._r));
  // Dưới 250 lượt cũ thì không đẩy khối lẻ.
  const srv2 = fakeServer(), C = archClient(Array.from({ length: 620 }, (_, i) => att(i)));
  await S.run(cfg(), C, srv2);
  assert.equal(C.db.archive.length, 120);
  assert.equal([...srv2.rows.values()].filter(r => r.key.startsWith(S.ARCH_PREFIX)).length, 0, 'no tiny archive chunk is pushed');
  assert.equal(S.mergeArchive([], Array.from({ length: 12000 }, (_, i) => att(i))).length, S.ATTEMPT_TOTAL_CAP - S.ATTEMPT_ACTIVE_CAP);
});

