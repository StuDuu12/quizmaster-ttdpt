'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
const ORIGIN = 'https://quiz.test';

// Chạy sw.js thật với bộ đệm chứa toàn file bản cũ và mạng trả file bản mới.
async function load(asset) {
  const handlers = {};
  const cache = { match: async () => new Response('old'), put: async () => {} };
  vm.runInNewContext(source, {
    self: { addEventListener: (type, fn) => { handlers[type] = fn; }, location: { origin: ORIGIN } },
    caches: { open: async () => cache, match: cache.match },
    fetch: async () => new Response('new'),
    Request: class { constructor(input) { this.url = input.url || input; } },
    Response, URL
  });
  let answer;
  handlers.fetch({ request: { method: 'GET', mode: 'no-cors', url: `${ORIGIN}/${asset}` }, respondWith: p => { answer = p; }, waitUntil: () => {} });
  return (await answer).text();
}

test('every app script comes from the network, so versions never mix after a deploy', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src="([\w.-]+\.js)"/g)].map(m => m[1]);
  assert.ok(scripts.includes('xlsx.js') && scripts.includes('docx.js'));
  for (const asset of [...scripts, 'compute-worker.js', 'style.css'].filter(s => s !== 'syllabus_data.js')) {
    assert.equal(await load(asset), 'new', asset);
  }
  assert.equal(await load('syllabus_data.js'), 'old', 'the heavy syllabus may come from the cache');
});
