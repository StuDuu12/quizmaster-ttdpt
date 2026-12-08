const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '../extension/scan-policy.js');
test('polite scan client exists', () => assert.ok(fs.existsSync(file)));
if (fs.existsSync(file)) {
  const P = require(file);
  const response = (status = 200, retryAfter = null) => ({ status, ok: status === 200, url: 'https://test.learning2ne1.com/view/luyentap.php', headers: { get: () => retryAfter }, text: async () => '<html></html>' });
  function rig(responses) {
    let clock = 100000, calls = 0;
    const waits = [];
    const client = P.createClient({ now: () => clock, random: () => 0, sleep: async ms => { waits.push(ms); clock += ms; }, fetch: async () => { calls++; return responses.shift(); }, intervalMs: 8000 });
    return { client, waits, calls: () => calls };
  }
  test('every request including POST waits after the previous response', async () => {
    const r = rig([response(), response()]);
    await r.client.request('https://test.learning2ne1.com/view/luyentap.php');
    await r.client.request('https://test.learning2ne1.com/view/score_luyen_tap.html', { method: 'POST' });
    assert.deepEqual(r.waits, [8000]);
  });
  test('reports attempts and HTTP statuses while retrying before the first completed round', async () => {
    let clock = 100000;
    const events = [], waits = [], responses = [response(429, '60'), response()];
    const client = P.createClient({ now: () => clock, random: () => 0,
      sleep: async (ms, label) => { waits.push(label); clock += ms; },
      fetch: async () => responses.shift(),
      onAttempt: info => events.push(['attempt', info.attempt]),
      onResponse: (at, info) => events.push(['response', info.status]) });
    await client.request('https://test.learning2ne1.com/view/luyentap.php');
    assert.deepEqual(events, [['attempt',0],['response',429],['attempt',1],['response',200]]);
    assert.match(waits[0], /429/);
  });
  test('a silent extension operation has a bounded wait and cannot leave controls busy forever', async () => {
    await assert.rejects(P.withTimeout(new Promise(() => {}), 10, 'Tiện ích không phản hồi'), /Tiện ích không phản hồi/);
    assert.equal(await P.withTimeout(Promise.resolve(7), 100, 'timeout'), 7);
  });
  test('stopping a pending GET aborts it without retries or a server-error cooldown', async () => {
    let calls = 0;
    const client = P.createClient({ fetch: (url, options) => {
      calls++;
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    } });
    const pending = client.request('https://test.learning2ne1.com/view/luyentap.php');
    await new Promise(resolve => setImmediate(resolve));
    client.cancel();
    await assert.rejects(pending, /dừng/i);
    assert.equal(calls, 1);
    assert.equal(client.blockedUntil, 0);
  });
  test('429 GET respects Retry-After before retry', async () => {
    const r = rig([response(429, '120'), response()]);
    await r.client.request('https://test.learning2ne1.com/view/luyentap.php');
    assert.equal(r.calls(), 2);
    assert.ok(r.waits.reduce((a,b) => a+b,0) >= 120000);
  });
  test('uncertain POST is never replayed', async () => {
    const r = rig([response(503, '60'), response()]);
    await assert.rejects(r.client.request('https://test.learning2ne1.com/view/score_luyen_tap.html', { method: 'POST' }));
    assert.equal(r.calls(), 1);
    assert.ok(r.client.blockedUntil >= 160000);
  });
  test('429 and 503 challenge pages stop without retry and keep server cooldown', async () => {
    for (const status of [429, 503]) {
      const challenge = response(status, '120');
      challenge.text = async () => '<title>Just a moment...</title>';
      const r = rig([challenge, response()]);
      await assert.rejects(r.client.request('https://test.learning2ne1.com/view/luyentap.php'), /xác minh/);
      assert.equal(r.calls(), 1);
      assert.ok(r.client.blockedUntil >= 220000);
    }
  });
  test('403 stops immediately; no security challenge retry', async () => {
    const r = rig([response(403), response()]);
    await assert.rejects(r.client.request('https://test.learning2ne1.com/view/luyentap.php'));
    assert.equal(r.calls(), 1);
  });
  test('HTTP-date Retry-After and persisted cooldown are honored', async () => {
    assert.equal(P.retryDelay('Thu, 01 Jan 1970 00:02:00 GMT', 0, 100000), 30000);
    assert.equal(P.retryDelay('Thu, 01 Jan 1970 00:04:00 GMT', 0, 100000), 140000);
    const r = rig([response()]); r.client.blockedUntil = 200000;
    await r.client.request('https://test.learning2ne1.com/view/luyentap.php');
    assert.deepEqual(r.waits, [100000]);
  });
}
