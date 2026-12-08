const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
test('concurrent extension writers retain both batches', async () => {
  const file = path.join(__dirname, '../extension/background.js');
  assert.ok(fs.existsSync(file), 'missing coordinated bank writer');
  let listener, stored = {};
  const context = vm.createContext({
    chrome: {
      runtime: { onMessage: { addListener: fn => { listener = fn; } } },
      storage: { local: {
        get: async () => structuredClone(stored),
        set: async data => { await new Promise(r => setTimeout(r, 5)); stored = { ...stored, ...structuredClone(data) }; }
      } }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/quiz-core.js'), 'utf8'), context);
  context.importScripts = () => {};
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  const send = item => new Promise(resolve => listener({ type: 'quizmaster_merge', items: [item] }, {}, resolve));
  const results = await Promise.all([
    send({ questionId: '1', type: 'fill', question: 'A', answer: 'a' }),
    send({ questionId: '2', type: 'fill', question: 'B', answer: 'b' })
  ]);
  assert.ok(results.every(r => r.ok));
  assert.equal(Object.keys(stored.quizmaster_bank).length, 2);
  const raw = await new Promise(resolve => listener({ type: 'quizmaster_merge_raw', items: [{ questionId: '1', type: 'multiplechoice', question: 'Raw', options: ['A','B'], answer: 'A', correctAnswers: ['A'] }] }, {}, resolve));
  assert.ok(raw.ok);
  assert.equal(raw.added, 1);
  assert.equal(Object.keys(stored.quizmaster_bank).length, 2);
  assert.equal(Object.keys(stored.quizmaster_raw_bank).length, 1);
  assert.equal(Object.values(stored.quizmaster_raw_bank)[0].correctAnswers, undefined);
});
test('main and test scans share ownership and retain global cooldown', async () => {
  let listener, stored = {};
  const context = vm.createContext({ chrome: {
    runtime: { onMessage: { addListener: fn => { listener = fn; } } },
    tabs: { get: async id => ({ id }) },
    storage: { local: {
      get: async () => structuredClone(stored),
      set: async data => { Object.assign(stored, structuredClone(data)); },
      remove: async key => { delete stored[key]; }
    } }
  } });
  context.importScripts = () => {};
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/background.js'), 'utf8'), context);
  const main = { tab: { id: 1 }, url: 'https://learning2ne1.com/view/chude_8.html' };
  const testSite = { tab: { id: 2 }, url: 'https://test.learning2ne1.com/view/chude_8.html' };
  const send = (type, sender, token, extra = {}) => new Promise(resolve => listener({ type, token, ...extra }, sender, resolve));
  assert.ok((await send('quizmaster_scan_acquire', main, 'main')).ok);
  assert.equal((await send('quizmaster_scan_acquire', testSite, 'test')).ok, false);
  await send('quizmaster_scan_pacing', main, 'main', { until: 900000 });
  await send('quizmaster_scan_release', main, 'main');
  const acquired = await send('quizmaster_scan_acquire', testSite, 'test');
  assert.ok(acquired.ok);
  assert.equal(acquired.cooldown, 900000);
  assert.equal((await send('quizmaster_scan_release', main, 'main')).ok, false);
  assert.equal(stored.quizmaster_scan_owner.token, 'test');
});
