'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extDir = path.join(__dirname, '..', 'extension');
const QuizCore = require(path.join(extDir, 'quiz-core.js'));
const QuizVerifier = require(path.join(extDir, 'verifier.js'));
const QuizScanPolicy = require(path.join(extDir, 'scan-policy.js'));

globalThis.QuizCore = QuizCore;
globalThis.QuizVerifier = QuizVerifier;
globalThis.QuizScanPolicy = QuizScanPolicy;

// ============================================================================
// Lightweight zero-dependency HTML DOM parser for E2E tests in pure Node.js
// ============================================================================
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function decodeEntities(str) {
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

class MiniText {
  constructor(text, parent = null) {
    this.nodeType = 3;
    this.data = text;
    this.parentNode = parent;
  }
  get textContent() { return this.data; }
  cloneNode() { return new MiniText(this.data, null); }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
}

class MiniElement {
  constructor(tagName, attrs = {}, parent = null) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.parentNode = parent;
    this.childNodes = [];
    this.dataset = {};
    this._listeners = {};
    this.hidden = 'hidden' in attrs;
    this._checked = 'checked' in attrs;
    this._disabled = 'disabled' in attrs;
    this._hasExplicitValue = Object.prototype.hasOwnProperty.call(attrs, 'value');
    this._value = attrs.value ?? '';
    this.open = 'open' in attrs;
    this.offsetHeight = 64;
    this.offsetWidth = 1200;
    this.style = {
      setProperty(k, v) { this[k] = String(v); },
      removeProperty(k) { delete this[k]; }
    };
    const self = this;
    this.classList = {
      _set() { return new Set((self.attrs.class || '').split(/\s+/).filter(Boolean)); },
      _save(s) { self.attrs.class = [...s].join(' '); },
      add(...cls) { const s = this._set(); cls.forEach(c => c && s.add(c)); this._save(s); },
      remove(...cls) { const s = this._set(); cls.forEach(c => s.delete(c)); this._save(s); },
      toggle(c, force) {
        const s = this._set();
        const has = s.has(c);
        const next = force === undefined ? !has : Boolean(force);
        if (next) s.add(c); else s.delete(c);
        this._save(s);
        return next;
      },
      contains(c) { return this._set().has(c); }
    };
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = v;
      }
    }
  }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get name() { return this.attrs.name || ''; }
  get type() { return (this.attrs.type || '').toLowerCase(); }
  get href() {
    const raw = this.getAttribute('href');
    if (raw === null) return '';
    try { return new URL(raw, this._baseUrl || 'http://127.0.0.1/view/chude_8.html').href; } catch { return raw; }
  }
  set href(v) { this.setAttribute('href', v); }
  get options() {
    return this.tagName === 'SELECT' ? this.querySelectorAll('option') : [];
  }
  get value() {
    if (this.tagName === 'SELECT' && !this._hasExplicitValue) {
      const opts = this.options;
      const sel = opts.find(o => 'selected' in o.attrs) || opts[0];
      return sel ? (sel.attrs.value ?? sel.textContent) : '';
    }
    if (this.tagName === 'OPTION' && !this._hasExplicitValue) return this.textContent;
    return this._value;
  }
  set value(v) { this._hasExplicitValue = true; this._value = String(v); this.attrs.value = String(v); }
  get checked() { return this._checked; }
  set checked(v) { this._checked = Boolean(v); }
  get disabled() { return this._disabled; }
  set disabled(v) { this._disabled = Boolean(v); }
  get innerHTML() { return this.textContent; }
  set innerHTML(html) {
    this.childNodes = [];
    const frag = parseHtml(String(html || ''), this._baseUrl);
    for (const ch of [...frag.childNodes]) {
      this.appendChild(ch);
    }
  }
  addEventListener(type, fn) {
    (this._listeners[type] ||= []).push(fn);
  }
  removeEventListener(type, fn) {
    if (!this._listeners[type]) return;
    this._listeners[type] = this._listeners[type].filter(f => f !== fn);
  }
  dispatchEvent(ev) {
    const type = typeof ev === 'string' ? ev : ev.type;
    const eventObj = typeof ev === 'string' ? { type } : ev;
    eventObj.target ||= this;
    eventObj.preventDefault ||= () => { eventObj.defaultPrevented = true; };
    eventObj.stopPropagation ||= () => { eventObj._stopped = true; };
    let cur = this;
    while (cur) {
      eventObj.currentTarget = cur;
      for (const fn of [...(cur._listeners?.[type] || [])]) {
        fn.call(cur, eventObj);
      }
      if (eventObj._stopped || eventObj.bubbles === false) break;
      cur = cur.parentNode;
    }
    return !eventObj.defaultPrevented;
  }
  click() {
    return this.dispatchEvent({ type: 'click', bubbles: true });
  }
  focus() {}
  blur() {}
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, bottom: 40, right: 200, width: 200, height: 40 }; }
  get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get ownerDocument() {
    let cur = this;
    while (cur && cur.parentNode) cur = cur.parentNode;
    return cur && cur.tagName === '#DOCUMENT' ? cur : null;
  }
  get previousElementSibling() {
    if (!this.parentNode) return null;
    const els = this.parentNode.children;
    const idx = els.indexOf(this);
    return idx > 0 ? els[idx - 1] : null;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const els = this.parentNode.children;
    const idx = els.indexOf(this);
    return idx >= 0 && idx < els.length - 1 ? els[idx + 1] : null;
  }
  prepend(node) {
    node.parentNode = this;
    this.childNodes.unshift(node);
  }
  before(node) {
    if (!this.parentNode) return;
    if (node.parentNode) node.remove();
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx < 0) return;
    node.parentNode = this.parentNode;
    this.parentNode.childNodes.splice(idx, 0, node);
  }
  after(node) {
    if (!this.parentNode) return;
    if (node.parentNode) node.remove();
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx < 0) return;
    node.parentNode = this.parentNode;
    this.parentNode.childNodes.splice(idx + 1, 0, node);
  }
  get children() { return this.childNodes.filter(n => n.nodeType === 1); }
  get textContent() {
    return this.childNodes.map(n => n.textContent).join('');
  }
  set textContent(v) {
    this.childNodes = [new MiniText(String(v ?? ''), this)];
  }
  getAttribute(name) {
    const k = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name.toLowerCase());
  }
  removeAttribute(name) {
    const k = name.toLowerCase();
    delete this.attrs[k];
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[camel];
    }
  }
  setAttribute(name, value) {
    const k = name.toLowerCase();
    this.attrs[k] = String(value);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }
  appendChild(node) {
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }
  append(...items) {
    for (const it of items) {
      this.appendChild(typeof it === 'string' ? new MiniText(it, this) : it);
    }
  }
  replaceChildren(...items) {
    this.childNodes = [];
    this.append(...items);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  replaceWith(replacement) {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx < 0) return;
    const node = typeof replacement === 'string' ? new MiniText(replacement, this.parentNode) : replacement;
    node.parentNode = this.parentNode;
    this.parentNode.childNodes.splice(idx, 1, node);
    this.parentNode = null;
  }
  cloneNode(deep = false) {
    const clone = new MiniElement(this.tagName.toLowerCase(), this.attrs, null);
    clone._checked = this._checked;
    clone._disabled = this._disabled;
    clone._value = this._value;
    if (deep) {
      for (const ch of this.childNodes) {
        clone.appendChild(ch.cloneNode(true));
      }
    }
    return clone;
  }
  matchesSimple(sel) {
    let s = sel.trim();
    if (!s) return false;
    // Parse tag
    const tagMatch = s.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      s = s.slice(tagMatch[1].length);
    }
    // Parse #id, .class, [attr...]
    const tokenRe = /(#([a-zA-Z0-9_-]+))|(\.([a-zA-Z0-9_-]+))|(\[([^\]]+)\])/g;
    let m;
    while ((m = tokenRe.exec(s)) !== null) {
      if (m[2]) {
        if (this.id !== m[2]) return false;
      } else if (m[4]) {
        const classes = this.className.split(/\s+/).filter(Boolean);
        if (!classes.includes(m[4])) return false;
      } else if (m[6]) {
        const expr = m[6].trim();
        const opMatch = expr.match(/^([a-zA-Z0-9_-]+)\s*(\^=|\*=|\$=|=)?\s*(?:["']([^"']*)["']|([^\s"']+))?$/);
        if (!opMatch) return false;
        const [, attrName, op, qVal, bareVal] = opMatch;
        const actual = this.getAttribute(attrName);
        if (!op) {
          if (actual === null) return false;
        } else {
          const expected = qVal ?? bareVal ?? '';
          if (actual === null) return false;
          if (op === '=' && actual !== expected) return false;
          if (op === '^=' && !actual.startsWith(expected)) return false;
          if (op === '*=' && !actual.includes(expected)) return false;
          if (op === '$=' && !actual.endsWith(expected)) return false;
        }
      }
    }
    return true;
  }
  matches(selectorList) {
    for (const raw of selectorList.split(',')) {
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) continue;
      if (!this.matchesSimple(parts[parts.length - 1])) continue;
      let cur = this.parentNode;
      let i = parts.length - 2;
      while (i >= 0 && cur && cur.nodeType === 1) {
        if (cur.matchesSimple(parts[i])) i--;
        cur = cur.parentNode;
      }
      if (i < 0) return true;
    }
    return false;
  }
  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === 1) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  getElementById(id) {
    return this.querySelector(`[id="${id}"]`);
  }
}

function parseHtml(html, baseUrl = '') {
  const doc = new MiniElement('#document');
  doc._baseUrl = baseUrl;
  const stack = [doc];
  const cleanHtml = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  let inRawTag = null;
  while ((m = tokenRe.exec(cleanHtml)) !== null) {
    const parent = stack[stack.length - 1];
    if (m[5] !== undefined) {
      if (inRawTag) {
        parent.appendChild(new MiniText(m[5], parent));
      } else {
        parent.appendChild(new MiniText(decodeEntities(m[5]), parent));
      }
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3] || '';
    const selfClose = m[4] === '/' || VOID_TAGS.has(tag);

    if (inRawTag) {
      if (isClose && tag === inRawTag) {
        inRawTag = null;
        if (stack.length > 1 && stack[stack.length - 1].tagName.toLowerCase() === tag) stack.pop();
      } else {
        parent.appendChild(new MiniText(m[0], parent));
      }
      continue;
    }

    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName.toLowerCase() === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = {};
    const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs[am[1].toLowerCase()] = decodeEntities(am[2] ?? am[3] ?? am[4] ?? '');
    }
    const el = new MiniElement(tag, attrs, parent);
    el._baseUrl = baseUrl;
    parent.appendChild(el);
    if (!selfClose) {
      stack.push(el);
      if (tag === 'script' || tag === 'style') inRawTag = tag;
    }
  }
  doc.documentElement = doc.querySelector('html') || doc;
  doc.head = doc.querySelector('head') || doc;
  doc.body = doc.querySelector('body') || doc;
  doc.visibilityState = 'visible';
  doc.createElement = tag => { const el = new MiniElement(tag); el._baseUrl = baseUrl; return el; };
  doc.createElementNS = (_ns, tag) => { const el = new MiniElement(tag); el._baseUrl = baseUrl; return el; };
  doc.createTextNode = txt => new MiniText(String(txt ?? ''));
  doc.createDocumentFragment = () => new MiniElement('#fragment');
  return doc;
}

class MiniDOMParser {
  parseFromString(html) {
    return parseHtml(html);
  }
}

// ============================================================================
// Mock learning2ne1.com HTTP Server
// ============================================================================
function renderCourseHtml() {
  return `<!DOCTYPE html>
<html lang="vi">
<head><title>Truyen thong da phuong tien - Chu de</title></head>
<body>
  <div class="learning-bit-box">
    <h3>Tong quan</h3>
    <p>Tien do: 0/260 cau</p>
    <a href="luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31&mode=BASIC">Luyen tap</a>
  </div>
  <div class="learning-bit-box">
    <h3>Xu ly du lieu</h3>
    <p>Tien do: 0/87 cau</p>
    <a href="luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC">Luyen tap</a>
  </div>
  <div class="learning-bit-box">
    <h3>Tin hieu</h3>
    <p>Tien do: 0/70 cau</p>
    <a href="luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=45&mode=BASIC">Luyen tap</a>
  </div>
</body>
</html>`;
}

function renderPracticeHtml(bitId) {
  const baseId = Number(bitId) * 100;
  return `<!DOCTYPE html>
<html lang="vi">
<head><title>Luyen tap bit ${bitId}</title></head>
<body>
<script>const TIME_LIMIT = 300;</script>
<form method="POST" action="score_luyen_tap.html">
  <input type="hidden" name="id_de_luyen_tap" value="attempt-${bitId}-1" />
  <div class="form-ques">
    <input type="hidden" name="id0" value="${baseId + 1}" />
    <h5 class="title" id="question"><span class="exam">Cau 1:</span> [Bit ${bitId}] Tan so lay mau toi thieu theo dinh ly Nyquist khi f_max = 20 kHz la bao nhieu?</h5>
    <label class="container">20 kHz <input type="radio" name="ans_user0" value="opt1" /></label>
    <label class="container">40 kHz <input type="radio" name="ans_user0" value="opt2" /></label>
    <label class="container">80 kHz <input type="radio" name="ans_user0" value="opt3" /></label>
    <label class="container">10 kHz <input type="radio" name="ans_user0" value="opt4" /></label>
  </div>
  <div class="form-ques">
    <input type="hidden" name="id1" value="${baseId + 2}" />
    <h5 class="title" id="question"><span class="exam">Cau 2:</span> [Bit ${bitId}] Ghep noi loai phuong tien voi dac diem tuong ung</h5>
    <table>
      <tr>
        <td>a. Phuong tien Tinh</td>
        <td>1. Van ban va Hinh anh</td>
      </tr>
      <tr>
        <td>b. Phuong tien Dong</td>
        <td>2. Video va Am thanh</td>
      </tr>
    </table>
    <select name="1,1"><option value="1">1</option><option value="2">2</option></select>
    <select name="2,1"><option value="1">1</option><option value="2">2</option></select>
  </div>
  <div class="form-ques">
    <input type="hidden" name="id2" value="${baseId + 3}" />
    <h5 class="title" id="question"><span class="exam">Cau 3:</span> [Bit ${bitId}] Hinh anh dang song duoi day thuoc ma duong _____</h5>
    <img class="title-img" src="../images/wave_bit_${bitId}.png" alt="wave" />
    <input type="text" name="ans_user2" placeholder="Dien cau tra loi" />
  </div>
  <div class="form-ques">
    <input type="hidden" name="id3" value="${baseId + 4}" />
    <h5 class="title" id="question"><span class="exam">Cau 4:</span> [Bit ${bitId}] Sap xep quy trinh so hoa tin hieu PCM</h5>
    <ul class="sortable" id="sortable3">
      <li>Lay mau (Sampling)</li>
      <li>Luong tu hoa (Quantization)</li>
      <li>Ma hoa (Encoding)</li>
    </ul>
  </div>
</form>
</body>
</html>`;
}

function renderScoreHtml(pct, withTable = false) {
  const tableHtml = withTable ? `
    <table class="table">
      <thead><tr><th>#</th><th>Câu hỏi</th><th>Đáp án đã chọn</th><th>Đáp án đúng</th><th>Kết quả</th><th>Thời gian</th><th>Learning Bit</th></tr></thead>
      <tbody>
        <tr>
          <td>1</td>
          <td>[Bit 31] Tan so lay mau toi thieu theo dinh ly Nyquist khi f_max = 20 kHz la bao nhieu?<small class="text-muted">multiplechoice</small></td>
          <td>40 kHz</td>
          <td>40 kHz</td>
          <td>Dung</td>
          <td>5 giay</td>
          <td>Tong quan</td>
        </tr>
        <tr>
          <td>2</td>
          <td>[Bit 31] Hinh anh dang song duoi day thuoc ma duong _____<small class="text-muted">fill</small></td>
          <td>Manchester</td>
          <td>Manchester</td>
          <td>Dung</td>
          <td>6 giay</td>
          <td>Tong quan</td>
        </tr>
      </tbody>
    </table>` : '';

  return `<!DOCTYPE html>
<html lang="vi">
<head><title>Kết quả luyện tập</title></head>
<body>
  <div class="summary-header">
    <h2>Tổng quan - Tỷ lệ đạt: 80%</h2>
    <p class="final-score">Kết quả bài làm của bạn: ${pct}%</p>
  </div>
  ${tableHtml}
</body>
</html>`;
}

describe('E2E Mock LMS (learning2ne1.com) integration', () => {
  let server;
  let baseUrl;
  let requestLog = [];
  let throttleHits = 0;
  let lockedBits = new Set();

  before(async () => {
    server = http.createServer((req, res) => {
      requestLog.push({ method: req.method, url: req.url });
      const u = new URL(req.url, 'http://127.0.0.1');

      if (u.pathname === '/view/chude_8.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderCourseHtml());
        return;
      }
      if (u.pathname === '/view/luyentap.php') {
        const bitId = u.searchParams.get('id_learning_bit_khoa_hoc') || '31';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (lockedBits.has(bitId)) {
          res.end('<html><body><div class="alert alert-danger">Bạn đã trượt chưa đạt 80% quá 3 lần nên bài luyện tập đã bị khóa 12 giờ. Vui lòng quay lại sau.</div></body></html>');
          return;
        }
        res.end(renderPracticeHtml(bitId));
        return;
      }
      if (u.pathname === '/view/show_score_lt.html') {
        const pct = Number(u.searchParams.get('pct') || '100');
        const withTable = u.searchParams.get('with_table') === '1';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderScoreHtml(pct, withTable));
        return;
      }
      if (u.pathname === '/view/throttle_once') {
        throttleHits++;
        if (throttleHits === 1) {
          res.writeHead(429, { 'Retry-After': '1', 'Content-Type': 'text/plain' });
          res.end('Too Many Requests');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body>OK after backoff</body></html>');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  function localOnlyFetch(url, opts) {
    const parsed = new URL(String(url));
    assert.equal(parsed.hostname, '127.0.0.1', `Blocked unexpected external network call to ${parsed.hostname}`);
    return fetch(url, opts);
  }

  test('QuizScanPolicy + QuizCore extracts all 4 question types, image URLs, and TIME_LIMIT=300 over local HTTP', async () => {
    requestLog = [];
    let clock = 100000;
    const sleeps = [];
    const client = QuizScanPolicy.createClient({
      now: () => clock,
      random: () => 0,
      sleep: async ms => { sleeps.push(ms); clock += ms; },
      fetch: localOnlyFetch,
      intervalMs: 2500
    });

    const courseRes = await client.request(`${baseUrl}/view/chude_8.html`);
    const courseDoc = parseHtml(courseRes.html);
    const topicLinks = courseDoc.querySelectorAll('.learning-bit-box a[href]');
    assert.equal(topicLinks.length, 3, 'Should discover all 3 topic links from chude_8.html');

    const quizUrl = new URL(topicLinks[0].getAttribute('href'), courseRes.url).href;
    const quizRes = await client.request(quizUrl);
    assert.equal(sleeps.length, 1, 'Pacing interval must wait between requests');
    assert.ok(sleeps[0] >= 2500, 'Interval wait must respect minimum 2500ms policy');

    const tlMatch = quizRes.html.match(/const\s+TIME_LIMIT\s*=\s*(\d+)/);
    assert.equal(Number(tlMatch?.[1]), 300, 'Must detect TIME_LIMIT=300 from luyentap.php');

    const quizDoc = parseHtml(quizRes.html);
    const extracted = QuizCore.extractQuiz(quizDoc, quizRes.url);
    assert.equal(extracted.length, 4, 'Must extract all 4 question panels');

    const byType = Object.fromEntries(extracted.map(q => [q.type, q]));
    assert.ok(byType.multiplechoice, 'Missing multiplechoice question');
    assert.equal(byType.multiplechoice.selectionMode, 'single');
    assert.deepEqual(byType.multiplechoice.options, ['20 kHz', '40 kHz', '80 kHz', '10 kHz']);

    assert.ok(byType.match, 'Missing match question');
    assert.equal(byType.match.matchData.colA.length, 2);
    assert.equal(byType.match.matchData.colB.length, 2);
    assert.equal(byType.match.matchData.colA[0].key, 'a');
    assert.equal(byType.match.matchData.colB[1].key, '2');

    assert.ok(byType.fill, 'Missing fill question');
    assert.equal(byType.fill.blankCount, 1);
    assert.equal(byType.fill.imageUrl, `${baseUrl}/images/wave_bit_31.png`);

    assert.ok(byType.sequences, 'Missing sequences question');
    assert.deepEqual(byType.sequences.sequenceItems, [
      'Lay mau (Sampling)',
      'Luong tu hoa (Quantization)',
      'Ma hoa (Encoding)'
    ]);

    // Verify 429 retry-after backoff over local HTTP
    throttleHits = 0;
    const retryRes = await client.request(`${baseUrl}/view/throttle_once`);
    assert.ok(retryRes.html.includes('OK after backoff'));
    assert.equal(throttleHits, 2);
  });

  test('QuizVerifier extracts aggregate % from show_score_lt.html and deduces provenTrue & provenFalse end-to-end', async () => {
    const quizHtml = await (await localOnlyFetch(`${baseUrl}/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31`)).text();
    const quizUrl = `${baseUrl}/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31`;
    const qs = QuizCore.extractQuiz(parseHtml(quizHtml), quizUrl);
    assert.equal(qs.length, 4);

    // Fetch 100% score page (ignoring the 80% pass threshold text)
    const score100Html = await (await localOnlyFetch(`${baseUrl}/view/show_score_lt.html?pct=100&with_table=1`)).text();
    const score100Doc = parseHtml(score100Html);
    const parsed100 = QuizVerifier.extractScoreFromDocument(score100Doc, 4);
    assert.equal(parsed100.scorePct, 100);
    assert.equal(parsed100.correct, 4);

    // Also verify QuizCore.extractResults reads the result table cleanly
    const resultsRows = QuizCore.extractResults(score100Doc, [], `${baseUrl}/view/show_score_lt.html`, false);
    assert.equal(resultsRows.length, 2);
    assert.equal(resultsRows[0].answer, '40 kHz');
    assert.equal(resultsRows[1].answer, 'Manchester');

    // Fetch 75% score page for attempt 2 (3 proven + 1 new wrong answer)
    const score75Html = await (await localOnlyFetch(`${baseUrl}/view/show_score_lt.html?pct=75`)).text();
    const parsed75 = QuizVerifier.extractScoreFromDocument(parseHtml(score75Html), 4);
    assert.equal(parsed75.scorePct, 75);
    assert.equal(parsed75.correct, 3);

    const k0 = QuizCore.keyOf(qs[0]);
    const k1 = QuizCore.keyOf(qs[1]);
    const k2 = QuizCore.keyOf(qs[2]);
    const k3 = QuizCore.keyOf(qs[3]);

    const v0 = { choices: ['40 kHz'] };
    const v1 = { pairs: [{ a: 'a', b: '1' }, { a: 'b', b: '2' }] };
    const v2 = { blanks: ['Manchester'] };
    const v3 = { order: ['Lay mau (Sampling)', 'Luong tu hoa (Quantization)', 'Ma hoa (Encoding)'] };

    const att1Items = [
      { key: k0, value: v0, sig: QuizVerifier.canonicalAnswer(qs[0], v0) },
      { key: k1, value: v1, sig: QuizVerifier.canonicalAnswer(qs[1], v1) },
      { key: k2, value: v2, sig: QuizVerifier.canonicalAnswer(qs[2], v2) },
      { key: k3, value: v3, sig: QuizVerifier.canonicalAnswer(qs[3], v3) }
    ];

    const qExtra = {
      questionId: '9999',
      type: 'multiplechoice',
      selectionMode: 'single',
      question: 'Cau hoi moi thu 5',
      options: ['A', 'B'],
      sourceUrl: quizUrl
    };
    const kExtra = QuizCore.keyOf(qExtra);
    const vExtraWrong = { choices: ['A'] };

    const att1 = { id: 'e2e-att-1', total: 4, scorePct: parsed100.scorePct, correct: parsed100.correct, items: att1Items };
    const att2 = {
      id: 'e2e-att-2',
      total: 4,
      scorePct: parsed75.scorePct,
      correct: parsed75.correct,
      items: [
        ...att1Items.filter(it => it.key !== k1), // câu nối cột không mang bằng chứng từ lượt này sang lượt khác
        { key: kExtra, value: vExtraWrong, sig: QuizVerifier.canonicalAnswer(qExtra, vExtraWrong) }
      ]
    };

    const questionsByKey = { [k0]: qs[0], [k1]: qs[1], [k2]: qs[2], [k3]: qs[3], [kExtra]: qExtra };
    const solved = QuizVerifier.solveAttempts([att1, att2], { questionsByKey });

    // Everything but the match question (its column B is reshuffled per attempt) is provenTrue from the 100% attempt, plus qExtra has 2 options and A is provenFalse => B is provenTrue by N-1 elimination!
    assert.ok(solved.provenTrue[k0], 'k0 should be provenTrue');
    assert.equal(solved.provenTrue[k1], undefined, 'a match question is never proven from attempt scores');
    assert.ok(solved.provenTrue[k2], 'k2 should be provenTrue');
    assert.ok(solved.provenTrue[k3], 'k3 should be provenTrue');
    assert.equal(solved.provenFalse[kExtra]?.length, 1, 'Wrong option A on qExtra must be provenFalse');
    assert.deepEqual(solved.provenTrue[kExtra]?.value, { choices: ['B'] }, 'N-1 elimination must prove B true');
  });

  test('QuizCollector runs full raw-only multi-topic scan against mock LMS with zero POSTs', async () => {
    requestLog = [];
    const storageMap = new Map();
    const sessionMap = new Map();
    const localStorage = {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    };
    const sessionStorage = {
      getItem: k => (sessionMap.has(k) ? sessionMap.get(k) : null),
      setItem: (k, v) => sessionMap.set(k, String(v)),
      removeItem: k => sessionMap.delete(k)
    };

    // Build mock DOM on chude_8.html (collector.init injects its own banner & controls)
    const courseUrl = `${baseUrl}/view/chude_8.html`;
    const doc = parseHtml(renderCourseHtml(), courseUrl);
    let clock = 500000;
    let memBank = {};

    const ctx = {
      URL,
      URLSearchParams,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      AbortController,
      fetch: localOnlyFetch,
      DOMParser: class { parseFromString(h) { return parseHtml(h, courseUrl); } },
      MutationObserver: class { observe() {} disconnect() {} },
      document: doc,
      localStorage,
      sessionStorage,
      chrome: {},
      crypto: { randomUUID: () => 'e2e-uuid-1' },
      addEventListener: () => {},
      navigator: {
        locks: {
          request: async (_name, _opts, cb) => cb({ name: 'quizmaster-test-scan' })
        }
      },
      location: new URL(courseUrl)
    };
    ctx.globalThis = ctx;
    ctx.window = ctx;
    vm.createContext(ctx);

    for (const file of ['quiz-core.js', 'verifier.js', 'scan-policy.js', 'collector.js']) {
      vm.runInContext(fs.readFileSync(path.join(extDir, file), 'utf8'), ctx, { filename: file });
    }

    const collector = ctx.QuizCollector.create({
      getBank: () => memBank,
      saveBank: async next => { memBank = next; },
      toast: () => {},
      clock: {
        now: () => clock,
        sleep: async ms => { clock += ms; },
        operationTimeoutMs: 5000
      }
    });

    await collector.init();
    // Configure 1 single cycle (non-continuous), raw-only across all 3 topics
    doc.getElementById('qm-practice-url').value = courseUrl;
    doc.getElementById('qm-all-bits').checked = true;
    doc.getElementById('qm-continuous').checked = false;
    doc.getElementById('qm-request-delay').value = '3';
    const rawBtn = doc.getElementById('qm-start-raw');
    rawBtn.click();

    // Wait for async raw scan cycle to complete (bounded 5s timeout)
    const waitStart = Date.now();
    while (rawBtn.disabled && Date.now() - waitStart < 5000) {
      await new Promise(r => setTimeout(r, 15));
    }
    assert.equal(rawBtn.disabled, false, 'Raw scan should finish cleanly within timeout');

    const savedRaw = JSON.parse(localStorage.getItem('quizmaster_raw_bank') || '{}');
    const rawItems = Object.values(savedRaw);
    assert.equal(rawItems.length, 12, 'Should collect 4 questions x 3 topics = 12 unique raw questions');

    const types = new Set(rawItems.map(q => q.type));
    assert.deepEqual([...types].sort(), ['fill', 'match', 'multiplechoice', 'sequences']);

    const bits = JSON.parse(localStorage.getItem('quizmaster_bits') || '{}');
    assert.equal(bits['127.0.0.1:31'], 'Tong quan');
    assert.equal(bits['127.0.0.1:34'], 'Xu ly du lieu');
    assert.equal(bits['127.0.0.1:45'], 'Tin hieu');

    // Strict safety: ZERO POST requests to score_luyen_tap.html!
    const posts = requestLog.filter(r => r.method === 'POST' || r.url.includes('score_luyen_tap'));
    assert.equal(posts.length, 0, 'Raw scan must NEVER send POST or touch score_luyen_tap.html');
  });

  test('QuizCollector skips LMS-locked topics cleanly and stops without infinite retry when all topics are locked', async () => {
    const runWithLockedBits = async (bitsToLock, continuous) => {
      lockedBits = new Set(bitsToLock);
      requestLog = [];
      const storageMap = new Map();
      const sessionMap = new Map();
      const localStorage = {
        getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: k => storageMap.delete(k)
      };
      const sessionStorage = {
        getItem: k => (sessionMap.has(k) ? sessionMap.get(k) : null),
        setItem: (k, v) => sessionMap.set(k, String(v)),
        removeItem: k => sessionMap.delete(k)
      };
      const courseUrl = `${baseUrl}/view/chude_8.html`;
      const doc = parseHtml(renderCourseHtml(), courseUrl);
      let clock = 600000;
      let memBank = {};
      const timers = new Set();
      const origSetTimeout = setTimeout;
      const ctx = {
        URL,
        URLSearchParams,
        console,
        setTimeout: (fn, ms) => { const id = origSetTimeout(fn, ms); timers.add(id); return id; },
        clearTimeout: id => { timers.delete(id); clearTimeout(id); },
        setInterval,
        clearInterval,
        AbortController,
        fetch: localOnlyFetch,
        DOMParser: class { parseFromString(h) { return parseHtml(h, courseUrl); } },
        MutationObserver: class { observe() {} disconnect() {} },
        document: doc,
        localStorage,
        sessionStorage,
        chrome: {},
        crypto: { randomUUID: () => 'e2e-lock-uuid' },
        addEventListener: () => {},
        navigator: {
          locks: {
            request: async (_name, _opts, cb) => cb({ name: 'quizmaster-test-scan' })
          }
        },
        location: new URL(courseUrl)
      };
      ctx.globalThis = ctx;
      ctx.window = ctx;
      vm.createContext(ctx);

      try {
        for (const file of ['quiz-core.js', 'verifier.js', 'scan-policy.js', 'collector.js']) {
          vm.runInContext(fs.readFileSync(path.join(extDir, file), 'utf8'), ctx, { filename: file });
        }
        const collector = ctx.QuizCollector.create({
          getBank: () => memBank,
          saveBank: async next => { memBank = next; },
          toast: () => {},
          clock: {
            now: () => clock,
            sleep: async ms => { clock += ms; },
            operationTimeoutMs: 5000
          }
        });
        await collector.init();
        doc.getElementById('qm-practice-url').value = courseUrl;
        doc.getElementById('qm-all-bits').checked = true;
        doc.getElementById('qm-continuous').checked = continuous;
        doc.getElementById('qm-auto-resume').checked = true;
        doc.getElementById('qm-request-delay').value = '3';

        const rawBtn = doc.getElementById('qm-start-raw');
        rawBtn.click();
        const waitStart = Date.now();
        while (rawBtn.disabled && Date.now() - waitStart < 5000) {
          await new Promise(r => origSetTimeout(r, 15));
        }
        assert.equal(rawBtn.disabled, false, 'Collector should finish/stop cleanly within timeout');
        return {
          raw: JSON.parse(localStorage.getItem('quizmaster_raw_bank') || '{}'),
          scanState: JSON.parse(localStorage.getItem('quizmaster_scan') || '{}'),
          progressText: doc.getElementById('qm-scan-progress')?.textContent || '',
          pillsHtml: doc.getElementById('qm-topic-pills')?.innerHTML || '',
          stopDisabled: doc.getElementById('qm-stop-scan')?.disabled
        };
      } finally {
        for (const id of timers) clearTimeout(id);
        lockedBits.clear();
      }
    };

    // Case A: Topic 31 is LMS-locked while 34 and 45 stay unlocked -> skips 31 cleanly & harvests 8 questions from 34 + 45
    const partial = await runWithLockedBits(['31'], false);
    assert.equal(Object.keys(partial.raw).length, 8, 'Should skip locked bit 31 and harvest 8 questions from bits 34 & 45');
    assert.equal(partial.scanState.topicStats['127.0.0.1:31']?.locked, true);
    assert.match(partial.scanState.topicStats['127.0.0.1:31']?.lockReason || '', /khóa 12 giờ/i);
    assert.match(partial.pillsHtml, /\(khóa LMS\)/);

    // Case B: All 3 topics LMS-locked even with continuous + autoResume ON -> stops immediately without 20s infinite retry loop
    const allLocked = await runWithLockedBits(['31', '34', '45'], true);
    assert.equal(Object.keys(allLocked.raw).length, 0);
    assert.equal(allLocked.scanState.lmsLockedAll, true, 'Must persist lmsLockedAll flag');
    assert.match(allLocked.progressText, /Tất cả chủ đề đang bị hệ thống LMS khóa/);
    assert.doesNotMatch(allLocked.progressText, /Tự động tiếp tục sau/i, 'Must NOT schedule 20s infinite auto-retry loop when all topics are locked');
    assert.equal(allLocked.stopDisabled, true, 'Stop button must be disabled when fatal lockout halts auto-retry');
  });

  test('QuizComputeWorker handles ping, solveAttempts, clusterFamilies, findNearDuplicates, and unknown op cleanly', () => {
    const ComputeWorker = require(path.join(extDir, 'compute-worker.js'));
    const ping = ComputeWorker.handleComputeRequest({ id: 1, op: 'ping' });
    assert.equal(ping.id, 1);
    assert.equal(ping.ok, true);
    assert.equal(ping.result.alive, true);
    assert.equal(ping.result.hasVerifier, true);

    const qs = [
      { questionId: 'w1', type: 'multiplechoice', question: 'Phát biểu nào sau đây là đúng nhất về đặc điểm của mã đường Manchester?', options: ['A', 'B'] },
      { questionId: 'w2', type: 'multiplechoice', question: 'Phát biểu nào sau đây đúng nhất về đặc điểm của mã đường Manchester?', options: ['A', 'B'] },
      { questionId: 'w3', type: 'multiplechoice', question: 'Tính dung lượng ảnh tĩnh không nén có độ phân giải 1024x768, 24 bit màu?', options: ['1', '2'] },
      { questionId: 'w4', type: 'multiplechoice', question: 'Tính dung lượng ảnh tĩnh không nén có độ phân giải 1920x1080, 16 bit màu?', options: ['1', '2'] }
    ];

    const dedup = ComputeWorker.handleComputeRequest({
      id: 2,
      op: 'findNearDuplicates',
      payload: { questions: qs, opts: { threshold: 0.85 } }
    });
    assert.equal(dedup.ok, true);
    assert.equal(dedup.result.pairs.length, 1);
    assert.equal(dedup.result.pairs[0].keyA, 'id:w1');
    assert.equal(dedup.result.pairs[0].keyB, 'id:w2');

    const fam = ComputeWorker.handleComputeRequest({
      id: 3,
      op: 'clusterFamilies',
      payload: { questions: qs, drafts: {} }
    });
    assert.equal(fam.ok, true);
    assert.ok(Array.isArray(fam.result.families));

    const solve = ComputeWorker.handleComputeRequest({
      id: 4,
      op: 'solveAttempts',
      payload: {
        attempts: [{ id: 'w-a1', total: 1, correct: 1, items: [{ key: 'id:w1', value: { choices: ['A'] }, sig: 'mc:a' }] }],
        opts: { questionsByKey: { 'id:w1': qs[0] } }
      }
    });
    assert.equal(solve.ok, true);
    assert.ok(solve.result.provenTrue['id:w1']);

    const bad = ComputeWorker.handleComputeRequest({ id: 5, op: 'notARealOp' });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /Unknown worker op/i);
  });

  test('QuizMaster v3.0.0 full DOMContentLoaded boot, question load, mode switching, and Lab sub-tabs run with zero runtime/TDZ errors', async () => {
    const rootDir = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    const doc = parseHtml(html, 'http://127.0.0.1/');

    // Sample bank covering all 4 question types so boot renders real questions
    const sampleBank = [
      {
        questionId: 'boot-1',
        type: 'multiplechoice',
        selectionMode: 'single',
        question: 'Tần số lấy mẫu tối thiểu theo định lý Nyquist khi f_max = 20 kHz là bao nhiêu?',
        options: ['20 kHz', '40 kHz', '80 kHz', '10 kHz'],
        answer: '40 kHz',
        answerState: 'verified',
        learningBit: 'Tín hiệu',
        sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=45'
      },
      {
        questionId: 'boot-2',
        type: 'match',
        question: 'Ghép nối loại phương tiện với đặc điểm tương ứng',
        matchData: {
          colA: [{ key: 'a', text: 'Phương tiện Tĩnh' }, { key: 'b', text: 'Phương tiện Động' }],
          colB: [{ key: '1', text: 'Văn bản và Hình ảnh' }, { key: '2', text: 'Video và Âm thanh' }]
        },
        answer: 'a -> 1 | b -> 2',
        answerState: 'verified',
        learningBit: 'Tổng quan',
        sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
      },
      {
        questionId: 'boot-3',
        type: 'fill',
        question: 'Mã đường chuyển mức giữa mỗi bit gọi là _____',
        blankCount: 1,
        answer: 'Manchester',
        answerState: 'verified',
        learningBit: 'Tín hiệu',
        sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=45'
      },
      {
        questionId: 'boot-4',
        type: 'sequences',
        question: 'Sắp xếp quy trình số hóa tín hiệu PCM',
        sequenceItems: ['Lấy mẫu', 'Lượng tử hóa', 'Mã hóa'],
        answer: 'Lấy mẫu -> Lượng tử hóa -> Mã hóa',
        answerState: 'verified',
        learningBit: 'Xử lý dữ liệu',
        sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34'
      }
    ];

    const storageMap = new Map();
    const sessionMap = new Map();
    const localStorage = {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    };
    const sessionStorage = {
      getItem: k => (sessionMap.has(k) ? sessionMap.get(k) : null),
      setItem: (k, v) => sessionMap.set(k, String(v)),
      removeItem: k => sessionMap.delete(k)
    };

    const timers = new Set();
    const intervals = new Set();
    const origSetTimeout = setTimeout;
    const origSetInterval = setInterval;
    const winListeners = {};

    const mockFetch = async url => {
      const u = String(url);
      if (u.includes('raw_question_bank.json') || u.includes('question_bank.json')) {
        return { ok: true, status: 200, json: async () => sampleBank, text: async () => JSON.stringify(sampleBank) };
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    };

    const ctx = {
      URL,
      URLSearchParams,
      Blob,
      console,
      Math,
      Date,
      JSON,
      RegExp,
      Map,
      Set,
      Promise,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Error,
      TypeError,
      ReferenceError,
      Uint8Array,
      TextEncoder,
      TextDecoder,
      AbortController,
      CSS: { escape: s => String(s).replace(/([^\w-])/g, '\\$1') },
      crypto: {
        randomUUID: () => 'boot-test-uuid',
        getRandomValues: arr => { for (let i = 0; i < arr.length; i++) arr[i] = (i * 37 + 13) & 255; return arr; },
        subtle: globalThis.crypto?.subtle
      },
      setTimeout: (fn, ms) => { const id = origSetTimeout(fn, ms); timers.add(id); return id; },
      clearTimeout: id => { timers.delete(id); clearTimeout(id); },
      setInterval: (fn, ms) => { const id = origSetInterval(fn, ms); intervals.add(id); return id; },
      clearInterval: id => { intervals.delete(id); clearInterval(id); },
      requestAnimationFrame: fn => { const id = origSetTimeout(() => fn(Date.now()), 0); timers.add(id); return id; },
      cancelAnimationFrame: id => { timers.delete(id); clearTimeout(id); },
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { observe() {} disconnect() {} },
      MutationObserver: class { observe() {} disconnect() {} },
      DOMParser: MiniDOMParser,
      fetch: mockFetch,
      document: doc,
      localStorage,
      sessionStorage,
      location: new URL('http://127.0.0.1/'),
      history: { replaceState() {}, pushState() {} },
      navigator: { clipboard: { writeText: async () => {} } },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener: (t, fn) => { (winListeners[t] ||= []).push(fn); },
      removeEventListener: (t, fn) => { if (winListeners[t]) winListeners[t] = winListeners[t].filter(f => f !== fn); },
      confirm: () => false,
      alert: () => {},
      prompt: () => null,
      scrollTo: () => {},
      innerWidth: 1280,
      innerHeight: 800,
      DEFAULT_QUESTION_BANK: sampleBank
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);

    const unhandled = [];
    const onUnhandled = err => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);

    try {
      // Load every script in exact index.html order
      const scripts = [
        path.join(rootDir, 'syllabus_data.js'),
        path.join(extDir, 'quiz-core.js'),
        path.join(extDir, 'verifier.js'),
        path.join(extDir, 'ai.js'),
        path.join(extDir, 'template.js'),
        path.join(extDir, 'xlsx.js'),
        path.join(extDir, 'docx.js'),
        path.join(extDir, 'sync.js'),
        path.join(extDir, 'db.js'),
        path.join(extDir, 'qr-svg.js'),
        path.join(extDir, 'lab-visuals.js'),
        path.join(extDir, 'ui-pro.js'),
        path.join(extDir, 'ui-study.js'),
        path.join(extDir, 'runner-core.js'),
        path.join(rootDir, 'app.js')
      ];
      for (const scriptPath of scripts) {
        vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), ctx, { filename: path.basename(scriptPath) });
      }

      // Trigger all DOMContentLoaded listeners and await their completion!
      const dclHandlers = doc._listeners.DOMContentLoaded || [];
      assert.ok(dclHandlers.length >= 1, 'app.js must register a DOMContentLoaded listener');
      for (const fn of dclHandlers) {
        await fn({ type: 'DOMContentLoaded', target: doc, currentTarget: doc });
      }
      // Flush microtasks & immediate timers
      await new Promise(r => origSetTimeout(r, 30));

      assert.equal(unhandled.length, 0, `Unhandled promise rejections during boot: ${unhandled.map(e => e?.stack || e).join('\n')}`);

      // Verify initial boot completes into Kho câu hỏi with real data & live clock
      const rawCount = Number(doc.getElementById('header-raw-count')?.textContent || '0');
      assert.ok(rawCount >= 4, `Expected header-raw-count >= 4 after boot, got ${rawCount}`);
      const initialCards = doc.querySelectorAll('#bank-items-grid .kho-card');
      assert.ok(initialCards.length >= 4, `Expected >= 4 rendered Kho cards after boot, got ${initialCards.length}`);

      // Verify top clock initialized (no longer stuck at --:--:--)
      const clockText = doc.getElementById('timer-display')?.textContent || '';
      assert.notEqual(clockText.trim(), '--:--:--', 'Header clock (#timer-display) must initialize after boot');

      // Verify v3.2.0 Kyoto Academic Atelier & 20 Semantic Accents rendered live
      assert.ok(doc.querySelector('.qm-brand-hairline'), 'Missing 3px .qm-brand-hairline');
      assert.ok(doc.querySelector('.logo-icon .qm-brand-logo-svg'), 'Missing bespoke 2-tone .qm-brand-logo-svg');
      assert.ok(doc.querySelector('#bank-section .kho-head .qm-header-wave-motif'), 'Missing decorative .qm-header-wave-motif in .kho-head');
      assert.ok(doc.querySelector('#kho-progress .kho-prog-ticks'), 'Missing .kho-prog-ticks in Broadcast Progress Meter');
      assert.ok(doc.querySelectorAll('#bank-type-tabs .qm-type-dot').length === 4, 'Missing 4 colored .qm-type-dot dots in sidebar');
      assert.ok(doc.querySelectorAll('.kho-panel-dot').length === 3, 'Missing 3 sidebar .kho-panel-dot indicators');
      assert.ok(doc.querySelector('#bank-items-grid .kho-index-stamp'), 'Missing zero-padded .kho-index-stamp');
      assert.ok(doc.querySelector('#bank-items-grid .kho-topic-tag .qm-topic-dot'), 'Missing .kho-topic-tag + .qm-topic-dot');
      assert.ok(doc.querySelector('#bank-items-grid .ai-seq .ai-seq-num'), 'Missing .ai-seq-num sequential badges');
      assert.ok(doc.querySelector('#bank-items-grid .kho-btn-ghost-ref'), 'Missing .kho-btn-ghost-ref footer reference buttons');

      // Verify Light / Dark (Obsidian Studio) / Sepia theme switching works with 0 errors
      for (const th of ['dark', 'sepia', 'light']) {
        const tBtn = doc.querySelector(`[data-display-theme="${th}"]`);
        assert.ok(tBtn, `Missing theme button for ${th}`);
        tBtn.click();
        assert.equal(doc.documentElement.dataset.theme, th, `<html> data-theme should switch to ${th}`);
      }

      // Verify v3.1.0 Motion modes (full / lite / off) toggle cleanly on <html>
      for (const mMode of ['lite', 'off', 'full']) {
        const mBtn = doc.querySelector(`[data-display-motion="${mMode}"]`);
        assert.ok(mBtn, `Missing motion button for ${mMode}`);
        mBtn.click();
        assert.equal(doc.documentElement.dataset.motion, mMode, `<html> data-motion should switch to ${mMode}`);
      }

      // Verify v3.1.0 Sliding Pill attached to .mode-switch & #lab-sub-tabs
      assert.ok(doc.querySelector('.mode-switch .qm-slide-pill'), '.mode-switch must have .qm-slide-pill');
      assert.ok(doc.querySelector('#lab-sub-tabs .qm-slide-pill'), '#lab-sub-tabs must have .qm-slide-pill');

      // Nối cột: mỗi cặp là một hàng, đổi ô chọn thì chữ vế phải đổi theo ngay
      const pairRow = doc.querySelector('#bank-items-grid .kho-card[data-type="match"] .kho-pair');
      assert.ok(pairRow?.querySelector('select[data-a]'), 'Nối cột card must render one .kho-pair row per column A item');
      assert.ok(pairRow.querySelector('.kho-pair-text'), 'Nối cột row must show the paired column B text');
      const pairSelect = pairRow.querySelector('select[data-a]');
      pairSelect.value = '';
      pairSelect.dispatchEvent({ type: 'change', bubbles: true });
      assert.ok(pairRow.classList.contains('is-empty'), 'Clearing a pair must mark its row empty in place');
      assert.match(pairRow.querySelector('.kho-pair-text').textContent, /Chưa ghép/);
      // Điền từ: chữ trong đề đổi theo ô đáp án
      const fillCard = doc.querySelector('#bank-items-grid .kho-card[data-type="fill"]');
      const fillInput = fillCard.querySelector('input[data-blank]');
      fillInput.value = 'Manchester';
      fillInput.dispatchEvent({ type: 'change', bubbles: true });
      assert.equal(fillCard.querySelector('[data-fill]').textContent, 'Manchester', 'Stem blank must mirror the fill answer');
      // FLIP reorder on Sắp xếp card
      const seqMoveBtn = doc.querySelector('#bank-items-grid .ai-seq [data-move="1"]');
      assert.ok(seqMoveBtn, 'Sắp xếp card must have [data-move="1"] reorder button');
      seqMoveBtn.click();

      // Switch to Practice mode -> q-title must update from "Đang tải câu hỏi..." to actual question text
      doc.getElementById('btn-mode-practice').click();
      await new Promise(r => origSetTimeout(r, 15));
      const qTitlePractice = doc.getElementById('q-title')?.textContent || '';
      assert.notEqual(qTitlePractice.trim(), 'Đang tải câu hỏi...', 'q-title must update in Practice mode');
      assert.ok(qTitlePractice.trim().length > 10, `q-title should contain real question text, got: ${qTitlePractice}`);

      // Switch to 3-Topic Runner Monitor mode -> renders 3 separate topic screen columns (#31, #34, #45)
      doc.getElementById('btn-mode-runner').click();
      await new Promise(r => origSetTimeout(r, 15));
      assert.equal(doc.getElementById('runner-section').classList.contains('hidden'), false, '#runner-section must become visible');
      const runnerScreens = doc.querySelectorAll('#runner-screens-grid .qm-topic-screen');
      assert.equal(runnerScreens.length, 3, '3-Topic Monitor must render 3 separate topic screens');
      assert.deepEqual(runnerScreens.map(el => el.dataset.bitId), ['31', '34', '45']);

      // Switch to Exam mode -> renders real question & 5-min exam timer
      doc.getElementById('btn-mode-exam').click();
      await new Promise(r => origSetTimeout(r, 15));
      const qTitleExam = doc.getElementById('q-title')?.textContent || '';
      assert.notEqual(qTitleExam.trim(), 'Đang tải câu hỏi...', 'q-title must update in Exam mode');

      // Switch back to Kho (raw) mode
      doc.getElementById('btn-mode-raw').click();
      await new Promise(r => origSetTimeout(r, 15));
      const cards = doc.querySelectorAll('#bank-items-grid .kho-card');
      assert.ok(cards.length >= 4, `Expected >= 4 rendered Kho cards in raw mode, got ${cards.length}`);

      // Verify v3.3.0 Zero-Flicker In-Place Editing, Footer Separator, No Yellow Draft Stripe, & Single-Choice Radio
      assert.ok(doc.querySelector('#bank-items-grid .kho-footer-sep'), 'Card footer must include .kho-footer-sep divider');
      assert.equal(doc.querySelectorAll('#bank-items-grid .kho-card.is-draft-card').length, 0, 'Normal draft cards must not get noisy .is-draft-card yellow stripe');
      const mcCardBefore = doc.querySelector('#bank-items-grid .kho-card[data-type="multiplechoice"]');
      const sibCardBefore = doc.querySelector('#bank-items-grid .kho-card[data-type="match"]');
      assert.ok(mcCardBefore && sibCardBefore, 'Expected multiplechoice and match cards rendered');
      const mcKey = mcCardBefore.dataset.key;
      const sibKey = sibCardBefore.dataset.key;
      const radioInputs = mcCardBefore.querySelectorAll('input[data-choice]');
      assert.ok(radioInputs.length === 4 && radioInputs[0].type === 'radio', 'Single-choice MC card must render crisp radio inputs');
      // Wait for initial stagger classes to clear before testing in-place edit
      doc.querySelectorAll('#bank-items-grid .kho-card').forEach(c => c.classList.remove('qm-stagger-in'));
      radioInputs[1].checked = true;
      radioInputs[1].dispatchEvent({ type: 'change', bubbles: true });
      await new Promise(r => origSetTimeout(r, 15));
      const mcCardAfterEdit = [...doc.querySelectorAll('#bank-items-grid .kho-card')].find(c => c.dataset.key === mcKey);
      const sibCardAfterEdit = [...doc.querySelectorAll('#bank-items-grid .kho-card')].find(c => c.dataset.key === sibKey);
      assert.equal(mcCardAfterEdit, mcCardBefore, 'Clicking an option must NOT replace/re-render the card DOM node');
      assert.equal(sibCardAfterEdit, sibCardBefore, 'Clicking an option must NOT replace sibling card DOM nodes');
      assert.equal(doc.querySelectorAll('#bank-items-grid .qm-stagger-in').length, 0, 'In-place edit must NOT re-trigger .qm-stagger-in');
      assert.ok(mcCardAfterEdit.querySelector('.raw-options label.is-picked .kho-opt-picked-tag'), 'Picked option must update .is-picked and .kho-opt-picked-tag in-place');

      // Click Chốt đáp án on MC card -> patchSingleCard must update ONLY that card, keeping sibling exact DOM identity!
      mcCardAfterEdit.querySelector('[data-lock]')?.click();
      await new Promise(r => origSetTimeout(r, 20));
      const mcCardAfterLock = [...doc.querySelectorAll('#bank-items-grid .kho-card')].find(c => c.dataset.key === mcKey);
      const sibCardAfterLock = [...doc.querySelectorAll('#bank-items-grid .kho-card')].find(c => c.dataset.key === sibKey);
      assert.equal(sibCardAfterLock, sibCardBefore, 'Locking MC card must NOT re-render sibling match card');
      assert.ok(mcCardAfterLock.classList.contains('is-locked'), 'Locked card must have .is-locked class');
      assert.equal(doc.querySelectorAll('#bank-items-grid .qm-stagger-in').length, 0, 'Single-card lock must NOT re-trigger .qm-stagger-in');

      // Open Docs -> Signal Lab and switch through ALL 6 Lab sub-tabs without any error!
      doc.getElementById('btn-mode-docs').click();
      doc.getElementById('docs-open-lab')?.click();
      for (const labTab of ['waves', 'reverse', 'crc', 'huffman', 'signals', 'formulas']) {
        const tabBtn = doc.querySelector(`#lab-sub-tabs [data-lab-tab="${labTab}"]`);
        assert.ok(tabBtn, `Missing Lab sub-tab button for ${labTab}`);
        tabBtn.click();
        const panel = doc.querySelector(`[data-lab-panel="${labTab}"]`);
        assert.ok(panel && !panel.hidden, `Lab sub-panel ${labTab} should become visible on click`);
      }

      // Verify v3.1.0 Packet Timeline animation toggles ON and auto-pauses when leaving signals tab (0 idle CPU!)
      doc.querySelector('#lab-sub-tabs [data-lab-tab="signals"]').click();
      const animBtn = doc.getElementById('lab-pkg-anim-toggle');
      assert.ok(animBtn, 'Missing #lab-pkg-anim-toggle button');
      animBtn.click();
      assert.equal(animBtn.getAttribute('aria-pressed'), 'true');
      assert.ok(doc.querySelector('#calc-pkg-svg svg[data-animated="true"]'), 'Packet SVG should animate when toggled ON');
      doc.querySelector('#lab-sub-tabs [data-lab-tab="huffman"]').click();
      assert.equal(animBtn.getAttribute('aria-pressed'), 'false', 'Packet animation must auto-pause when leaving signals tab');
      assert.ok(doc.querySelectorAll('#calc-huff-out [data-huff-symbol]').length >= 4, 'Huffman code pills must expose data-huff-symbol');

      // Verify Lab outputs actually populated (Line code SVG + 20 Formula Cheat Cards)
      assert.ok((doc.getElementById('lab-wave-grid')?.textContent || '').length > 0 || doc.querySelectorAll('#lab-wave-grid svg').length > 0, 'Wave grid must render');
      assert.ok(doc.querySelectorAll('#lab-formula-grid .lab-calc-box').length >= 20, '20 Formula Cheat Cards must render');

      // Exercise real top-level modals (Analytics Dashboard + 1-shared Mastery Tooltip + Health Backup) with zero runtime errors
      doc.getElementById('btn-analytics')?.click();
      await new Promise(r => origSetTimeout(r, 25));
      assert.ok(doc.querySelector('.qm-analytics-modal'), 'Analytics modal must open');
      doc.querySelector('.qm-analytics-modal [data-qm-close]')?.click();
      assert.equal(doc.querySelectorAll('.qm-mastery-tooltip').length, 0, 'Shared mastery tooltip must be cleaned up on modal close');
      doc.getElementById('btn-health-backup')?.click();
      await new Promise(r => origSetTimeout(r, 25));

      assert.equal(unhandled.length, 0, `Unhandled rejections after mode, lab, motion & modal switches: ${unhandled.map(e => e?.stack || e).join('\n')}`);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      for (const id of timers) clearTimeout(id);
      for (const id of intervals) clearInterval(id);
    }
  });

  test('Extension mode chrome.storage.onChanged echo guard prevents grid wipe & preserves card DOM identity on answer edit', async () => {
    const rootDir = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    const doc = parseHtml(html, 'chrome-extension://test-ext/practice.html');

    // Note: q1 intentionally omits selectionMode to verify default-to-single radio detection!
    const extBank = {
      'id:ext-1': {
        questionId: 'ext-1',
        type: 'multiplechoice',
        question: 'Trong truyền thông số, định lý Nyquist phát biểu tần số lấy mẫu tối thiểu là?',
        options: ['f_max', '2 * f_max', '4 * f_max', '0.5 * f_max'],
        learningBit: 'Tín hiệu'
      },
      'id:ext-2': {
        questionId: 'ext-2',
        type: 'multiplechoice',
        question: 'Chuẩn nén ảnh tĩnh phổ biến sử dụng biến đổi DCT là?',
        options: ['JPEG', 'WAV', 'PCM', 'HDB3'],
        learningBit: 'Xử lý dữ liệu'
      }
    };

    const storageState = {
      quizmaster_raw_bank: extBank,
      quizmaster_bank: {},
      quizmaster_ai_answers: {},
      quizmaster_deleted: {},
      quizmaster_bits: {},
      quizmaster_docs: [],
      quizmaster_attempts: [],
      quizmaster_deduction: {},
      quizmaster_epoch: 1
    };
    const storageListeners = [];
    const emitStorageChange = (key, oldVal, newVal) => {
      const changes = { [key]: { oldValue: oldVal, newValue: newVal } };
      for (const fn of storageListeners) fn(changes, 'local');
    };

    const timers = new Set();
    const intervals = new Set();
    const origSetTimeout = setTimeout;
    const origSetInterval = setInterval;

    const chromeMock = {
      runtime: {
        id: 'test-ext-id',
        sendMessage: async msg => {
          if (msg.type === 'quizmaster_ai_save') {
            const prev = JSON.parse(JSON.stringify(storageState.quizmaster_ai_answers));
            const nextDraft = msg.draft ? { ...msg.draft, rev: ((prev[msg.key]?.rev) || 0) + 1 } : { deleted: true, rev: ((prev[msg.key]?.rev) || 0) + 1 };
            const nextMap = { ...prev, [msg.key]: nextDraft };
            storageState.quizmaster_ai_answers = nextMap;
            // Fire chrome.storage.onChanged SYNCHRONOUSLY before sendMessage resolves — exact race that caused v3.2 flashing!
            emitStorageChange('quizmaster_ai_answers', prev, nextMap);
            return { ok: true, draft: nextDraft };
          }
          if (msg.type === 'quizmaster_merge_raw') {
            const QuizCore = require(path.join(extDir, 'quiz-core.js'));
            storageState.quizmaster_raw_bank = QuizCore.rawBankFrom(storageState.quizmaster_raw_bank, msg.items || []);
            return { ok: true, bank: storageState.quizmaster_raw_bank };
          }
          if (msg.type === 'quizmaster_notes_get_all') return { ok: true, notes: {} };
          if (msg.type === 'quizmaster_fsrs_get_all') return { ok: true, cards: {} };
          return { ok: true };
        }
      },
      storage: {
        local: {
          get: (keys, cb) => {
            const arr = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(storageState);
            const out = {};
            for (const k of arr) if (k in storageState) out[k] = storageState[k];
            if (typeof cb === 'function') cb(out);
            return Promise.resolve(out);
          },
          set: (obj, cb) => {
            Object.assign(storageState, obj);
            if (typeof cb === 'function') cb();
            return Promise.resolve();
          }
        },
        onChanged: {
          addListener: fn => storageListeners.push(fn)
        }
      }
    };

    const lsMap = new Map();
    const ctx = {
      URL, URLSearchParams, Blob, console, Math, Date, JSON, RegExp, Map, Set, Promise, Array, Object, Number, String, Boolean,
      Error, TypeError, ReferenceError, Uint8Array, TextEncoder, TextDecoder, AbortController,
      CSS: { escape: s => String(s).replace(/([^\w-])/g, '\\$1') },
      crypto: { randomUUID: () => 'ext-uuid', getRandomValues: arr => arr, subtle: globalThis.crypto?.subtle },
      setTimeout: (fn, ms) => { const id = origSetTimeout(fn, ms); timers.add(id); return id; },
      clearTimeout: id => { timers.delete(id); clearTimeout(id); },
      setInterval: (fn, ms) => { const id = origSetInterval(fn, ms); intervals.add(id); return id; },
      clearInterval: id => { intervals.delete(id); clearInterval(id); },
      requestAnimationFrame: fn => { const id = origSetTimeout(() => fn(Date.now()), 0); timers.add(id); return id; },
      cancelAnimationFrame: id => { timers.delete(id); clearTimeout(id); },
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { observe() {} disconnect() {} },
      MutationObserver: class { observe() {} disconnect() {} },
      DOMParser: MiniDOMParser,
      fetch: async () => ({ ok: false, status: 404, json: async () => [], text: async () => '' }),
      document: doc,
      chrome: chromeMock,
      localStorage: { getItem: k => lsMap.get(k) ?? null, setItem: (k, v) => lsMap.set(k, String(v)), removeItem: k => lsMap.delete(k) },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      location: new URL('chrome-extension://test-ext/practice.html'),
      history: { replaceState() {}, pushState() {} },
      navigator: { clipboard: { writeText: async () => {} } },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      confirm: () => false,
      alert() {},
      prompt: () => null,
      scrollTo() {},
      innerWidth: 1280,
      innerHeight: 800
    };
    ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
    vm.createContext(ctx);

    const unhandled = [];
    const onUnhandled = err => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);

    try {
      for (const scriptPath of [
        path.join(rootDir, 'syllabus_data.js'),
        path.join(extDir, 'quiz-core.js'),
        path.join(extDir, 'verifier.js'),
        path.join(extDir, 'ai.js'),
        path.join(extDir, 'template.js'),
        path.join(extDir, 'xlsx.js'),
        path.join(extDir, 'docx.js'),
        path.join(extDir, 'sync.js'),
        path.join(extDir, 'db.js'),
        path.join(extDir, 'qr-svg.js'),
        path.join(extDir, 'lab-visuals.js'),
        path.join(extDir, 'ui-pro.js'),
        path.join(extDir, 'ui-study.js'),
        path.join(extDir, 'runner-core.js'),
        path.join(rootDir, 'app.js')
      ]) {
        vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), ctx, { filename: path.basename(scriptPath) });
      }
      for (const fn of (doc._listeners.DOMContentLoaded || [])) {
        await fn({ type: 'DOMContentLoaded', target: doc, currentTarget: doc });
      }
      await new Promise(r => origSetTimeout(r, 30));

      const card1Before = doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-1"]');
      const card2Before = doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-2"]');
      assert.ok(card1Before && card2Before, 'Extension boot must render both cards');

      // Missing selectionMode must still default to single-choice radio!
      const radios = card1Before.querySelectorAll('input[data-choice]');
      assert.equal(radios[0].type, 'radio', 'MC card without selectionMode must default to radio');

      // Clear initial stagger before triggering local edit + synchronous chrome.storage.onChanged echo
      doc.querySelectorAll('#bank-items-grid .kho-card').forEach(c => c.classList.remove('qm-stagger-in'));
      radios[1].checked = true;
      radios[1].dispatchEvent({ type: 'change', bubbles: true });
      await new Promise(r => origSetTimeout(r, 25));

      const card1AfterEcho = doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-1"]');
      const card2AfterEcho = doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-2"]');
      assert.equal(card1AfterEcho, card1Before, 'Same-tab chrome.storage.onChanged echo MUST NOT wipe/re-render card 1');
      assert.equal(card2AfterEcho, card2Before, 'Same-tab chrome.storage.onChanged echo MUST NOT wipe/re-render sibling card 2');
      assert.equal(doc.querySelectorAll('#bank-items-grid .qm-stagger-in').length, 0, 'Echo MUST NOT re-trigger .qm-stagger-in');

      // Now simulate a genuine REMOTE update from another tab to ext-2 ONLY -> must patch ONLY ext-2, keeping ext-1 untouched!
      const prevMap = JSON.parse(JSON.stringify(storageState.quizmaster_ai_answers));
      const nextMap = { ...prevMap, 'id:ext-2': { value: { choices: ['JPEG'] }, by: 'claude', locked: true, rev: 1, at: new Date().toISOString() } };
      storageState.quizmaster_ai_answers = nextMap;
      emitStorageChange('quizmaster_ai_answers', prevMap, nextMap);
      await new Promise(r => origSetTimeout(r, 20));

      assert.equal(doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-1"]'), card1Before, 'Remote update on ext-2 must keep ext-1 exact DOM node untouched');
      assert.ok(doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-2"]').classList.contains('is-locked'), 'Remote locked draft on ext-2 must patch in-place');

      // v3.3.6: Select All & Clear Selection must update checkboxes in-place without replacing card DOM nodes
      const card2Current = doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-2"]');
      doc.getElementById('kho-select-all')?.click();
      assert.equal(doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-1"]'), card1Before, 'Chọn tất cả must NOT wipe/re-render card 1');
      assert.equal(doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-2"]'), card2Current, 'Chọn tất cả must NOT wipe/re-render card 2');
      assert.equal(card1Before.querySelector('[data-select]')?.checked, true, 'Card 1 checkbox must be checked in-place');
      doc.getElementById('kho-sel-clear')?.click();
      assert.equal(doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-1"]'), card1Before, 'Bỏ chọn must NOT wipe/re-render card 1');
      assert.equal(card1Before.querySelector('[data-select]')?.checked, false, 'Card 1 checkbox must be unchecked in-place');

      // v3.3.7: Non-blocking Ctrl+F Find Bar groups matches directly on Kho page, highlights stem + options, updates live on remote edit
      const ctrlFExt = { type: 'keydown', key: 'f', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} };
      for (const fn of (doc._listeners.keydown || [])) fn(ctrlFExt);
      const findBarExt = doc.querySelector('.qm-find-bar');
      const findInputExt = doc.getElementById('qm-find-input');
      assert.ok(findBarExt && findInputExt, 'Ctrl+F in Kho must open non-blocking .qm-find-bar (NO modal backdrop)');
      assert.equal(doc.querySelector('.qm-modal-backdrop'), null, 'Ctrl+F Find Bar must NOT mount a blocking modal backdrop');
      findInputExt.value = 'JPEG';
      findInputExt.dispatchEvent({ type: 'input', bubbles: true });
      await new Promise(r => setTimeout(r, 220)); // Ctrl+F gom phím gõ (debounce 140ms)
      assert.equal(doc.getElementById('qm-find-count')?.textContent, '1/1', 'Find Bar must count 1/1 match for option keyword JPEG');
      const matchedCardExt = doc.querySelector('#bank-items-grid .kho-card[data-key="id:ext-2"]');
      assert.ok(matchedCardExt?.classList.contains('is-find-current'), 'Active matched card must carry .is-find-current highlight');
      assert.ok(matchedCardExt.querySelector('.raw-options mark.qm-hl'), 'Matching option text must be highlighted with <mark class="qm-hl">');
      const prevMap2 = JSON.parse(JSON.stringify(storageState.quizmaster_ai_answers));
      const nextMap2 = { ...prevMap2, 'id:ext-2': { value: { choices: ['WAV'] }, by: 'user', locked: true, rev: 2, at: new Date().toISOString() } };
      storageState.quizmaster_ai_answers = nextMap2;
      emitStorageChange('quizmaster_ai_answers', prevMap2, nextMap2);
      await new Promise(r => origSetTimeout(r, 20));
      assert.ok(doc.querySelector('.qm-find-bar'), 'Find Bar must stay open across live remote patch without closing');
      findInputExt.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
      assert.equal(doc.querySelector('.qm-find-bar'), null, 'Escape must remove Find Bar cleanly');

      // v3.3.9: Import Markdown with HTTPS + Base64 images -> images render in BOTH Kho cards AND Practice quiz mode!
      const mdPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const sampleMd = [
        '## Câu 1. Nhận diện dạng sóng NRZ-L từ ảnh nhập Markdown?',
        '- Chủ đề: XỬ LÝ DỮ LIỆU (BT) | Dạng: Trắc nghiệm | #9988',
        `![Ảnh sóng URL](https://learning2ne1.com/nrz_wave.png)`,
        `![Ảnh sóng Base64](${mdPng})`,
        '  - A. 101010',
        '  - B. 010101',
        '- **Đáp án (đã chốt):** 101010'
      ].join('\n');
      const mdInput = doc.getElementById('kho-md-file');
      assert.ok(mdInput, 'Hidden #kho-md-file input must exist');
      mdInput.files = [{ name: 'test_quiz.md', text: async () => sampleMd }];
      mdInput.dispatchEvent({ type: 'change', bubbles: true });
      await new Promise(r => origSetTimeout(r, 35));
      const importedCard = [...doc.querySelectorAll('#bank-items-grid .kho-card')].find(c => c.textContent.includes('NRZ-L'));
      assert.ok(importedCard, 'Imported Markdown question must render immediately in Kho');
      const cardImgs = [...importedCard.querySelectorAll('img.bank-question-image')].map(img => img.getAttribute('src'));
      assert.ok(cardImgs.includes('https://learning2ne1.com/nrz_wave.png'), 'Kho card must render imported HTTPS image');
      assert.ok(cardImgs.includes(mdPng), 'Kho card must render imported Base64 data:image/png');
      assert.ok(importedCard.classList.contains('is-locked'), 'Locked Markdown answer must import as locked');

      // Switch to Practice mode with topic filter or check quiz image rendering supports imported images too
      doc.getElementById('btn-mode-practice')?.click();
      await new Promise(r => origSetTimeout(r, 20));
      assert.equal(unhandled.length, 0, `Unhandled rejections after Markdown import + Practice switch: ${unhandled.map(e => e?.stack || e).join('\n')}`);
      doc.getElementById('btn-mode-raw')?.click();
      await new Promise(r => origSetTimeout(r, 15));

      // Verify v3.3.2 numeric group code + directly visible 6-digit QR (40s) inside #sync-panel
      const syncGroup = doc.getElementById('sync-group');
      const syncGen = doc.getElementById('sync-gen');
      const syncNowBtn = doc.getElementById('sync-now');
      const syncOn = doc.getElementById('sync-on');
      const advBox = doc.getElementById('sync-advanced-box');
      const totpBox = doc.getElementById('totp-box');
      assert.ok(syncGroup && syncGen && syncNowBtn && advBox && totpBox, 'Sync controls, #totp-box, and #sync-advanced-box must exist');
      assert.equal(syncGroup.classList.contains('secret-input'), false, 'Group code input must be readable plain text');
      assert.equal(syncGroup.getAttribute('inputmode'), 'numeric', 'Group code input must use numeric inputmode');
      assert.equal(syncGroup.closest('#sync-advanced-box'), null, '#sync-group must not be hidden inside #sync-advanced-box');
      assert.equal(syncGen.closest('#sync-advanced-box'), null, '#sync-gen must not be hidden inside #sync-advanced-box');
      assert.equal(totpBox.closest('#sync-advanced-box'), null, 'QR & 6-digit 40s box must be directly visible in #sync-panel');

      // Typing a numeric group code (even with spaces) + clicking #sync-now must auto-enable #sync-on
      syncGroup.value = '5829 140 376';
      syncOn.checked = false;
      syncNowBtn.click();
      await new Promise(r => origSetTimeout(r, 20));
      assert.equal(syncGroup.value, '5829140376', 'Spaces in numeric group code must be normalized');
      assert.equal(syncOn.checked, true, 'Clicking Đồng bộ ngay with a valid numeric code must auto-enable sync');

      // Clicking #sync-gen generates a pure 10-digit numeric code (no letters), enables sync, and renders 6-digit + QR (40s)
      syncGroup.value = '';
      syncOn.checked = false;
      syncGen.click();
      await new Promise(r => origSetTimeout(r, 25));
      assert.match(syncGroup.value, /^[1-9]\d{9}$/, 'Tạo mã nhóm must generate a pure 10-digit numeric code');
      assert.equal(syncOn.checked, true, 'Tạo mã nhóm must auto-enable sync');
      assert.equal(totpBox.hidden, false, 'QR & 6-digit 40s card must show immediately after creating a group code');
      assert.match(doc.getElementById('totp-code')?.textContent || '', /^\d{3} \d{3}$/, 'Must display formatted 6-digit numeric invite code');
      const remSec = Number(doc.getElementById('totp-remaining')?.textContent || '0');
      assert.ok(remSec >= 1 && remSec <= 40, `40s countdown must be in 1..40, got ${remSec}`);
      assert.ok(doc.querySelector('#totp-qr-box svg'), 'Must render dynamic 40s QR SVG code');
      assert.equal(unhandled.length, 0, `Unhandled rejections: ${unhandled.map(e => e?.stack || e).join('\n')}`);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      for (const id of timers) clearTimeout(id);
      for (const id of intervals) clearInterval(id);
    }
  });

  test('Web mode with QM_WEB_CONFIG.defaultGroup auto-loads public Kho read-only without code prompt', async () => {
    const rootDir = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    const doc = parseHtml(html, 'https://quizmaster-ttdpt.vercel.app/');
    const timers = [];
    const intervals = [];
    const origSetTimeout = setTimeout;
    const origSetInterval = setInterval;
    const storageMap = new Map();
    const fetchCalls = [];
    const mockRows = [
      {
        key: 'site:learning2ne1.com:id:pub-1',
        q: {
          questionId: 'pub-1',
          type: 'multiplechoice',
          question: 'Tần số lấy mẫu Nyquist tối thiểu bằng bao nhiêu lần tần số lớn nhất?',
          options: ['1 lần', '2 lần', '4 lần', '8 lần'],
          sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
        },
        a: { value: { choices: ['2 lần'] }, by: 'gemini', locked: true, rev: 1, at: '2026-12-08T01:00:00.000Z' },
        s: null,
        updated_at: '2026-12-08T01:00:00.000Z'
      },
      {
        key: '__bits__',
        q: { bits: { 'learning2ne1.com:31': 'Tổng quan' } },
        a: null,
        s: null,
        updated_at: '2026-12-08T01:00:00.000Z'
      }
    ];

    const ctx = {
      document: doc,
      console,
      URL,
      URLSearchParams,
      Blob,
      Date,
      Math,
      JSON,
      Promise,
      Set,
      Map,
      WeakMap,
      RegExp,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Error,
      TypeError,
      Uint8Array,
      Uint32Array,
      Int32Array,
      Float64Array,
      ArrayBuffer,
      TextEncoder,
      TextDecoder,
      BigInt,
      crypto: require('node:crypto').webcrypto,
      navigator: { clipboard: { writeText: async () => {} }, userAgent: 'MockBrowser' },
      location: { href: 'https://quizmaster-ttdpt.vercel.app/', protocol: 'https:', origin: 'https://quizmaster-ttdpt.vercel.app', pathname: '/', search: '', hash: '', reload() {} },
      history: { replaceState() {}, pushState() {} },
      QM_WEB_CONFIG: { url: 'https://demo.supabase.co', anonKey: 'sb_publishable_demo', defaultGroup: 'kho-demo-public-01', defaultRole: 'viewer' },
      localStorage: {
        getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, String(v)),
        removeItem: k => storageMap.delete(k)
      },
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      requestAnimationFrame: fn => { const id = origSetTimeout(() => fn(Date.now()), 0); timers.push(id); return id; },
      cancelAnimationFrame: id => clearTimeout(id),
      setTimeout: (fn, ms) => { const id = origSetTimeout(fn, Math.min(ms || 0, 20)); timers.push(id); return id; },
      clearTimeout,
      setInterval: (fn, ms) => { const id = origSetInterval(fn, Math.max(ms || 50, 5000)); intervals.push(id); return id; },
      clearInterval,
      confirm: () => true,
      alert: () => {},
      prompt: () => null,
      fetch: async (url, opts = {}) => {
        const u = String(url);
        const method = String(opts.method || 'GET').toUpperCase();
        fetchCalls.push({ url: u, method, headers: opts.headers || {} });
        if (u.includes('question_bank.json') || u.includes('raw_question_bank.json')) {
          return { ok: true, json: async () => [], text: async () => '[]', headers: { get: () => null } };
        }
        if (u.includes('/rest/v1/kho_items') && method === 'GET') {
          if (/[?&]limit=1(?:&|$)/.test(u)) {
            return { ok: true, json: async () => [{ key: 'id:pub-1' }], headers: { get: k => (String(k).toLowerCase() === 'content-range' ? '0-0/1' : null) } };
          }
          return { ok: true, json: async () => mockRows, headers: { get: () => null } };
        }
        return { ok: true, json: async () => [], text: async () => '[]', headers: { get: () => null } };
      },
      Event: class Event { constructor(type) { this.type = type; } },
      CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
      ResizeObserver: class ResizeObserver { observe() {} unobserve() {} disconnect() {} },
      getSelection: () => ({ toString: () => '' }),
      addEventListener() {},
      removeEventListener() {},
      innerWidth: 1280,
      innerHeight: 800,
      scrollTo() {},
      print() {}
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    doc.defaultView = ctx;
    vm.createContext(ctx);

    const unhandled = [];
    const onUnhandled = err => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      for (const scriptPath of [
        path.join(rootDir, 'syllabus_data.js'),
        path.join(extDir, 'quiz-core.js'),
        path.join(extDir, 'verifier.js'),
        path.join(extDir, 'ai.js'),
        path.join(extDir, 'template.js'),
        path.join(extDir, 'xlsx.js'),
        path.join(extDir, 'docx.js'),
        path.join(extDir, 'sync.js'),
        path.join(extDir, 'db.js'),
        path.join(extDir, 'qr-svg.js'),
        path.join(extDir, 'lab-visuals.js'),
        path.join(extDir, 'ui-pro.js'),
        path.join(extDir, 'ui-study.js'),
        path.join(extDir, 'runner-core.js'),
        path.join(rootDir, 'app.js')
      ]) {
        vm.runInContext(fs.readFileSync(scriptPath, 'utf8'), ctx, { filename: path.basename(scriptPath) });
      }
      for (const fn of (doc._listeners.DOMContentLoaded || [])) {
        await fn({ type: 'DOMContentLoaded', target: doc, currentTarget: doc });
      }
      await new Promise(r => origSetTimeout(r, 45));

      assert.equal(doc.getElementById('kho-welcome')?.hidden, true, 'Welcome gate must auto-hide when defaultGroup is configured');
      assert.equal(doc.getElementById('header-raw-count')?.textContent, '1', 'Header raw count must reflect pulled default public questions');
      const pubCards = doc.querySelectorAll('#bank-items-grid .kho-card');
      assert.equal(pubCards.length, 1, 'Pulled question card must render automatically without code prompt');
      assert.ok(pubCards[0].textContent.includes('Nyquist'), 'Rendered card must contain pulled question stem');

      // Verify v3.3.6: Realtime WebSocket defaults ON for zero-F5 multi-user updates
      assert.equal(doc.getElementById('sync-realtime')?.checked, true, 'Realtime WebSocket sync must default ON');
      // Verify v3.3.7 non-blocking Ctrl+F Find Bar in Kho highlights stem + options inline, and does NOT hijack Ctrl+F on other tabs (e.g. Docs/Practice)
      let defaultPrevented = false;
      const ctrlFEvent = { type: 'keydown', key: 'f', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault() { defaultPrevented = true; } };
      for (const fn of (doc._listeners.keydown || [])) fn(ctrlFEvent);
      assert.equal(defaultPrevented, true, 'Ctrl+F in Kho must open non-blocking Find Bar');
      const findBar = doc.querySelector('.qm-find-bar');
      const findInput = doc.getElementById('qm-find-input');
      assert.ok(findBar && findInput, 'Ctrl+F must mount .qm-find-bar and #qm-find-input');
      assert.equal(doc.querySelector('.qm-modal-backdrop'), null, 'Must NOT mount a blocking popup modal');
      findInput.value = 'nyquist';
      findInput.dispatchEvent({ type: 'input', bubbles: true });
      await new Promise(r => setTimeout(r, 220)); // Ctrl+F gom phím gõ (debounce 140ms)
      assert.equal(doc.getElementById('qm-find-count')?.textContent, '1/1', 'Find Bar must show 1/1 count');
      assert.ok(doc.querySelector('#bank-items-grid .kho-card.is-find-current mark.qm-hl'), 'Matched stem keyword must be highlighted inline on the Kho card');
      findInput.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
      assert.equal(doc.querySelector('.qm-find-bar'), null, 'Escape must cleanly remove Find Bar (0 idle RAM)');

      // Switch to Docs tab -> Ctrl+F must NOT hijack or switch back to Kho!
      doc.getElementById('btn-mode-docs')?.click();
      let docsPrevented = false;
      const ctrlFDocs = { type: 'keydown', key: 'f', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, preventDefault() { docsPrevented = true; } };
      for (const fn of (doc._listeners.keydown || [])) fn(ctrlFDocs);
      assert.equal(docsPrevented, false, 'Ctrl+F outside Kho (e.g. Docs) must leave current tab untouched');
      assert.equal(doc.querySelector('.qm-find-bar'), null, 'Find Bar must not open when Ctrl+F is pressed outside Kho');
      const supabaseGets = fetchCalls.filter(c => c.url.includes('/rest/v1/kho_items') && c.method === 'GET');
      const supabasePosts = fetchCalls.filter(c => c.url.includes('/rest/v1/kho_items') && c.method === 'POST');
      assert.ok(supabaseGets.length >= 1 && supabaseGets[0].headers['x-group-code'] === 'kho-demo-public-01', 'Must pull from configured defaultGroup');
      assert.equal(supabasePosts.length, 0, 'Default public viewer mode must NEVER push/overwrite Supabase');
      assert.equal(unhandled.length, 0, `Unhandled rejections: ${unhandled.map(e => e?.stack || e).join('\n')}`);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      for (const id of timers) clearTimeout(id);
      for (const id of intervals) clearInterval(id);
    }
  });
});
