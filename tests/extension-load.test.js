const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');
const extDir = path.join(rootDir, 'extension');

function loadContentBundle(urlStr = 'https://learning2ne1.com/view/chude_8.html') {
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  const contentJs = manifest.content_scripts[0].js;
  const ctx = {
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: async () => ({ ok: true, text: async () => '', json: async () => [] }),
    location: new URL(urlStr)
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of contentJs) {
    vm.runInContext(fs.readFileSync(path.join(extDir, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

function loadPopupBundle() {
  const ctx = {
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(extDir, 'quiz-core.js'), 'utf8'), ctx, { filename: 'quiz-core.js' });
  vm.runInContext(fs.readFileSync(path.join(extDir, 'popup.js'), 'utf8'), ctx, { filename: 'popup.js' });
  return ctx;
}

test('manifest is MV3-clean v3.4.68 with tabs, sidePanel, contextMenus, notifications, web-bridge, and commands alongside Nordic popup.html', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '3.4.68');
  assert.ok(manifest.background?.service_worker);
  assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length >= 2);
  for (const perm of ['storage', 'tabs', 'activeTab', 'alarms', 'sidePanel', 'contextMenus', 'notifications']) {
    assert.ok(manifest.permissions.includes(perm), `Missing MV3 permission: ${perm}`);
  }
  assert.ok(manifest.content_scripts[0].js.includes('runner-core.js'), 'LMS content script must load runner-core.js');
  const bridgeCs = manifest.content_scripts.find(cs => cs.js.includes('web-bridge.js'));
  assert.ok(bridgeCs, 'Missing web-bridge.js content script');
  assert.equal(bridgeCs.run_at, 'document_start', 'web-bridge.js must run at document_start for instant Vercel handshake');
  assert.ok(bridgeCs.matches.includes('https://quizmaster-ttdpt.vercel.app/*'));
  assert.ok(bridgeCs.matches.includes('https://*.vercel.app/*'));
  assert.ok(Array.isArray(bridgeCs.include_globs) && bridgeCs.include_globs.includes('https://quizmaster-ttdpt-*.vercel.app/*'));
  // Validate every Chrome MV3 match pattern (host wildcard must only be '*' or leading '*.')
  const validChromeMatch = pat => {
    if (pat === '<all_urls>') return true;
    const m = String(pat).match(/^(\*|https?|file|ftp):\/\/([^/]+)\/(.*)$/);
    if (!m) return false;
    const host = m[2];
    if (host === '*') return true;
    const cleanHost = host.startsWith('*.') ? host.slice(2) : host;
    return !cleanHost.includes('*');
  };
  for (const pat of [...(manifest.host_permissions || []), ...manifest.content_scripts.flatMap(cs => cs.matches || [])]) {
    assert.equal(validChromeMatch(pat), true, `Invalid Chrome MV3 match pattern: ${pat}`);
  }
  assert.equal(manifest.side_panel?.default_path, 'practice.html');
  assert.ok(manifest.commands?.['capture-page'], 'Missing capture-page command');
  assert.ok(manifest.commands?.['open-sidepanel'], 'Missing open-sidepanel command');

  const popupHtml = fs.readFileSync(path.join(extDir, 'popup.html'), 'utf8');
  assert.match(popupHtml, />v3.4.68</);
  assert.match(popupHtml, /id="btn-open-runner"/);
  assert.match(popupHtml, /class="qm-brand-hairline"/);
  assert.match(popupHtml, /stroke="#FFFFFF"/);
  assert.match(popupHtml, /id="popup-search"/);
  assert.match(popupHtml, /id="popup-search-results"/);
  assert.match(popupHtml, /id="btn-open-sidepanel"/);
  assert.match(popupHtml, /id="health-lms"/);
  assert.match(popupHtml, /id="health-sync"/);
  assert.match(popupHtml, /id="health-ai"/);
  assert.match(popupHtml, /id="course-select"/);
  assert.match(popupHtml, /id="btn-open-mycourses"/);
  // MV3 CSP clean: zero inline HTML event handlers
  assert.equal(/\son[a-z]+\s*=/i.test(popupHtml), false, 'popup.html must not contain inline event handlers');
});

test('v3.3.0 Nordic Slate & Sapphire CSS & Low-RAM audit: crisp tokens, Deep Slate Dark, zero beige/navy mud, zero will-change/feTurbulence/backdrop-filter/infinite, balanced braces', () => {
  const popupHtml = fs.readFileSync(path.join(extDir, 'popup.html'), 'utf8');
  const styleMatch = popupHtml.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'popup.html should contain <style>');
  const popupCss = styleMatch[1];
  const contentCss = fs.readFileSync(path.join(extDir, 'content.css'), 'utf8');

  const nordicTokens = ['#FFFFFF', '#F8FAFC', '#F1F5F9', '#E2E8F0', '#2563EB', '#059669', '#D97706', '#E11D48', '#0B0F19', '#0F172A', '#131B2E'];
  const forbiddenLegacy = ['#F6F2E9', '#EFEAE0', '#ECE6DA', '#1B2A4A'];

  for (const [name, css] of [['popup.html <style>', popupCss], ['extension/content.css', contentCss]]) {
    const opens = (css.match(/\{/g) || []).length;
    const closes = (css.match(/\}/g) || []).length;
    assert.equal(opens, closes, `Unbalanced CSS braces in ${name}: {=${opens} vs }=${closes}`);
    assert.match(css, /prefers-color-scheme:\s*dark/, `Missing prefers-color-scheme: dark in ${name}`);
    assert.match(css, /prefers-reduced-motion:\s*reduce/, `Missing prefers-reduced-motion: reduce in ${name}`);
    assert.match(css, /font-variant-numeric:\s*tabular-nums/, `Missing tabular-nums in ${name}`);
    assert.match(css, /::-webkit-scrollbar/, `Missing slim scrollbar rules in ${name}`);
    assert.match(css, /width:\s*6px/, `Missing 6px scrollbar width in ${name}`);
    assert.match(css, /120ms/, `Missing 120ms micro-transitions in ${name}`);
    assert.match(css, /inset 0 1px 0/, `Missing top hairline specular rim in ${name}`);
    for (const token of nordicTokens) {
      assert.ok(css.includes(token), `Missing Nordic Slate & Sapphire color token ${token} in ${name}`);
    }
    for (const legacy of forbiddenLegacy) {
      assert.equal(css.includes(legacy), false, `Found legacy muddy/navy token ${legacy} in ${name}`);
    }
    // Strict Low-RAM constraints
    assert.equal(/will-change/i.test(css), false, `Forbidden permanent will-change in ${name}`);
    assert.equal(/feTurbulence/i.test(css), false, `Forbidden feTurbulence in ${name}`);
    assert.equal(/backdrop-filter/i.test(css), false, `Forbidden backdrop-filter in ${name}`);
    assert.equal(/animation[^;{}]*infinite/i.test(css), false, `Forbidden infinite animation in ${name}`);
  }
  assert.match(popupCss, /\.qm-brand-hairline/);
  assert.match(popupCss, /\.health-strip/);
  assert.match(popupCss, /\.res-item\.is-active/);
  assert.match(popupCss, /\.launcher-shell/);
  assert.match(contentCss, /\.qm-mini-ribbon/);
  assert.match(contentCss, /\.qm-topic-bar/);
  assert.match(contentCss, /\.qm-velocity-svg/);
  assert.match(contentCss, /\.qm-inline-conf-badge/);
  assert.match(contentCss, /qm-overlays-hidden/);
  assert.match(contentCss, /is-round-saved/);
  assert.match(contentCss, /160ms cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/);
  assert.match(contentCss, /\.qm-card\.is-morphing/);
  assert.match(contentCss, /\.qm-card\.is-dragging/);
});

test('every extension and web script parses without syntax errors (including v3.0.0 modules when present)', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  const requiredFiles = new Set([
    'config.js',
    'syllabus_data.js',
    'popup.js',
    'app.js',
    'template.js',
    'xlsx.js',
    'docx.js',
    'sync.js',
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap(cs => cs.js)
  ]);

  for (const rel of requiredFiles) {
    const full = path.join(extDir, rel);
    assert.ok(fs.existsSync(full), `Missing extension file: ${rel}`);
    const src = fs.readFileSync(full, 'utf8');
    assert.doesNotThrow(() => new vm.Script(src, { filename: rel }), `Syntax error in ${rel}`);
  }

  // Check v2.0.0 & v3.0.0 sibling modules and any other extension/*.js files once present
  const optionalFiles = new Set(['db.js', 'ui-pro.js', 'qr-svg.js', 'lab-visuals.js', 'ui-study.js', 'compute-worker.js']);
  for (const entry of fs.readdirSync(extDir)) {
    if (entry.endsWith('.js')) optionalFiles.add(entry);
  }
  for (const rel of optionalFiles) {
    if (requiredFiles.has(rel)) continue;
    const full = path.join(extDir, rel);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, 'utf8');
    assert.doesNotThrow(() => new vm.Script(src, { filename: rel }), `Syntax error in ${rel}`);
  }
});

test('MV3 service worker loads cleanly without window/document globals', () => {
  const ctx = {
    chrome: {
      runtime: { onMessage: { addListener() {} }, onInstalled: { addListener() {} }, getURL: p => p },
      commands: { onCommand: { addListener() {} } },
      tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} }, create: async () => ({}) },
      alarms: { get: async () => null, create() {}, onAlarm: { addListener() {} } },
      storage: { local: { get: async () => ({}), set: async () => ({}), remove: async () => ({}) } },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
      contextMenus: { create() {}, removeAll(cb) { cb?.(); }, onClicked: { addListener() {} } },
      notifications: { create() {} },
      action: { setBadgeText() {}, setBadgeBackgroundColor() {} }
    },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, json: async () => [] })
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
  assert.ok(ctx.QuizCore && ctx.QuizSync && ctx.QuizAI);
  assert.equal(ctx.window, undefined);
  assert.equal(ctx.document, undefined);
});

test('content script bundle defines QuizCollector, drift, mini-dock, lockout, courses, and QuizHudHelpers', () => {
  const ctx = loadContentBundle();
  assert.equal(typeof ctx.QuizCollector?.create, 'function');
  assert.equal(typeof ctx.QuizCollector?.detectDrift, 'function');
  assert.equal(typeof ctx.QuizCollector?.applyDriftCheck, 'function');
  assert.equal(typeof ctx.QuizCollector?.isSessionExpiredResponse, 'function');
  assert.equal(typeof ctx.QuizCollector?.renderVelocitySparklineSVG, 'function');
  assert.equal(typeof ctx.QuizCollector?.formatMiniDockSummary, 'function');
  assert.equal(typeof ctx.QuizCollector?.lockout?.computeStatus, 'function');
  assert.equal(typeof ctx.QuizCollector?.courses?.extractFromDocument, 'function');
  assert.equal(typeof ctx.QuizHudHelpers?.classifyConfidence, 'function');
  assert.equal(typeof ctx.QuizHudHelpers?.markEliminatedOptionsInDOM, 'function');
  assert.equal(typeof ctx.QuizHudHelpers?.renderInlineConfidenceBadgesInDOM, 'function');
  assert.equal(typeof ctx.QuizHudHelpers?.toggleAllOverlays, 'function');
  assert.equal(typeof ctx.QuizHudHelpers?.clearPanelSelection, 'function');
  const contentSrc = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');
  assert.match(contentSrc, /id="qm-btn-clear-locked"/);
  assert.match(contentSrc, /async function clearLockedQuestions/);

  // Test clearPanelSelection across all 4 question types
  const mkPanel = controls => {
    const p = { querySelectorAll: sel => controls.filter(c => c._matches(sel)) };
    controls.forEach(c => { c.closest = s => (s === '.form-ques' ? p : null); c._events = []; c.dispatchEvent = e => c._events.push(e.type); });
    return p;
  };
  const mcInp = { checked: true, _matches: s => s.includes('radio') || s.includes('checkbox') };
  assert.equal(ctx.QuizHudHelpers.clearPanelSelection(mkPanel([mcInp]), { type: 'multiplechoice' }), true);
  assert.equal(mcInp.checked, false);
  assert.deepEqual(mcInp._events, ['input', 'change']);

  const fillInp = { value: '130', _matches: s => s.includes('text') };
  assert.equal(ctx.QuizHudHelpers.clearPanelSelection(mkPanel([fillInp]), { type: 'fill' }), true);
  assert.equal(fillInp.value, '');

  const seqChk = { checked: true, _matches: s => s.includes('sequences_quiz') };
  assert.equal(ctx.QuizHudHelpers.clearPanelSelection(mkPanel([seqChk]), { type: 'sequences' }), true);
  assert.equal(seqChk.checked, false);

  const selCtrl = {
    value: '2',
    selectedIndex: 2,
    options: [
      { index: 0, value: '', textContent: '-- Chọn --' },
      { index: 1, value: '1', textContent: '1' },
      { index: 2, value: '2', textContent: '2' }
    ],
    _matches: s => s === 'select'
  };
  assert.equal(ctx.QuizHudHelpers.clearPanelSelection(mkPanel([selCtrl]), { type: 'match' }), true);
  assert.equal(selCtrl.value, '');
  assert.equal(selCtrl.selectedIndex, 0);
});

test('v3.1.0 Popup Raycast-style Quick-Search keyboard navigation (ArrowUp/ArrowDown/Enter) and 3-dot Health Strip', () => {
  const ctx = loadPopupBundle();
  const { searchQuickLookup, computeHealthStates, stepResultIndex, handleSearchKey } = ctx.QuizPopupHelpers;
  const Q = ctx.QuizCore;

  const items = [];
  for (let i = 1; i <= 7; i++) {
    items.push({
      questionId: String(1000 + i),
      type: 'multiplechoice',
      question: `Câu hỏi về truyền thông đa phương tiện số ${i}`,
      options: ['Đáp án A', 'Đáp án B'],
      answer: i === 1 ? 'Đáp án A' : '',
      answerStatus: i === 1 ? 'verified' : 'missing',
      sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
    });
  }
  const key2 = Q.keyOf(items[1]);
  const key3 = Q.keyOf(items[2]);
  const drafts = {
    [key2]: { value: { choices: ['Mã đường Manchester'] }, by: 'gemini', locked: false, verify: { verdict: 'agree', confidence: 95, crossModel: true } },
    [key3]: { value: { choices: ['Đáp án B'] }, by: 'claude', locked: false, verify: { verdict: 'disagree', confidence: 90, crossModel: true } }
  };

  // Max 5 cap + accent-folded stem search
  const resAll = searchQuickLookup(items, 'truyen thong da phuong tien', drafts, {});
  assert.equal(resAll.total, 7);
  assert.equal(resAll.matches.length, 5);
  assert.equal(resAll.matches[0].conf.tier, 'green');
  assert.equal(resAll.matches[1].conf.tier, 'blue');
  assert.equal(resAll.matches[2].conf.tier, 'red');

  // Keyboard navigation: ArrowDown, ArrowUp wrap-around, Enter opens selected match
  assert.equal(stepResultIndex(0, 1, 5), 1);
  assert.equal(stepResultIndex(4, 1, 5), 0);
  assert.equal(stepResultIndex(0, -1, 5), 4);
  assert.equal(stepResultIndex(0, 1, 0), -1);

  const navDown = handleSearchKey('ArrowDown', 0, resAll.matches);
  assert.equal(navDown.handled, true);
  assert.equal(navDown.nextIndex, 1);
  assert.equal(navDown.openMatch, null);

  const navUp = handleSearchKey('ArrowUp', 0, resAll.matches);
  assert.equal(navUp.handled, true);
  assert.equal(navUp.nextIndex, 4);

  const navEnter = handleSearchKey('Enter', 1, resAll.matches);
  assert.equal(navEnter.handled, true);
  assert.equal(navEnter.openMatch.item.questionId, '1002');

  const navOther = handleSearchKey('Escape', 1, resAll.matches);
  assert.equal(navOther.handled, false);

  // Accent-folded search matching AI draft answer text
  const resDraft = searchQuickLookup(items, 'ma duong manchester', drafts, {});
  assert.equal(resDraft.total, 1);
  assert.equal(resDraft.matches[0].item.questionId, '1002');
  assert.equal(resDraft.matches[0].preview, 'Mã đường Manchester');

  // 3-Dot Health Strip state computation
  const hOk = computeHealthStates({
    activeTabUrl: 'https://learning2ne1.com/view/chude_8.html',
    syncSettings: { enabled: true },
    syncState: { lastAt: new Date().toISOString() },
    aiSettings: { provider: 'claude', apiKey: 'dummy-test-token', geminiKey: 'dummy-test-token-2' }
  });
  assert.equal(hOk.lms.state, 'ok');
  assert.equal(hOk.sync.state, 'ok');
  assert.equal(hOk.ai.state, 'ok');

  const hErr = computeHealthStates({
    activeTabUrl: 'https://learning2ne1.com/view/dangnhap.html',
    syncSettings: { enabled: true },
    syncState: { error: '401', errorAt: new Date().toISOString() },
    aiSettings: { provider: 'openai_compat', customBaseUrl: 'http://localhost:11434/v1', customApiKey: '' }
  });
  assert.equal(hErr.lms.state, 'err');
  assert.equal(hErr.sync.state, 'err');
  assert.equal(hErr.ai.state, 'ok');
});

test('v3.0.0 Collector Drift Detector, Session Expiry, Mini-Dock Summary, and Velocity Sparkline SVG', () => {
  const ctx = loadContentBundle();
  const C = ctx.QuizCollector;

  // Drift Detector: shuffled options should NOT trigger drift
  const oldQ = {
    questionId: '5001',
    type: 'multiplechoice',
    question: 'Tốc độ bit là gì?',
    options: ['Bit trên giây', 'Byte trên phút'],
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
  };
  const shuffledQ = { ...oldQ, options: ['Byte trên phút', 'Bit trên giây'] };
  assert.equal(C.detectDrift({ ...oldQ }, shuffledQ).drifted, false);

  // Changed option or changed stem MUST flag driftDetected + driftAt
  const changedQ = { ...oldQ, options: ['Bit trên giây', 'Kbps trên giây'] };
  const driftRes = C.detectDrift({ ...oldQ }, changedQ, '2026-12-05T15:00:00Z');
  assert.equal(driftRes.drifted, true);
  assert.equal(changedQ.driftDetected, true);
  assert.equal(changedQ.driftAt, '2026-12-05T15:00:00Z');
  assert.ok(driftRes.reasons.includes('options_changed'));

  // Session expiry detector
  assert.equal(C.isSessionExpiredResponse('https://learning2ne1.com/view/dangnhap.html', '<html></html>'), true);
  assert.equal(C.isSessionExpiredResponse('https://learning2ne1.com/view/chude_8.html', '<input type="password">'), true);
  assert.equal(C.isSessionExpiredResponse('https://learning2ne1.com/view/chude_8.html', '<div>OK</div>'), false);

  // v3.4.16: Null-safe LMS empty/lockout page reason detector
  assert.equal(typeof C.extractLmsEmptyPageReason, 'function');
  assert.equal(C.extractLmsEmptyPageReason(null, '').kind, 'empty');
  assert.equal(C.extractLmsEmptyPageReason({}, '').kind, 'empty');
  const lockDoc = {
    body: { textContent: 'Thông báo hệ thống: Bạn đã không đạt 80% quá 3 lần nên bài luyện tập bị khóa 12 giờ.' },
    querySelectorAll: () => [{ textContent: 'Bạn đã không đạt 80% quá 3 lần nên bài luyện tập bị khóa 12 giờ.' }]
  };
  const lockRes = C.extractLmsEmptyPageReason(lockDoc, 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31');
  assert.equal(lockRes.kind, 'lms_locked');
  assert.match(lockRes.message, /khóa 12 giờ/i);
  const loginRes = C.extractLmsEmptyPageReason({ body: { textContent: 'Vui lòng đăng nhập tài khoản để tiếp tục' }, querySelectorAll: () => [] }, 'https://learning2ne1.com/view/dangnhap.html');
  assert.equal(loginRes.kind, 'session_expired');
  const noticeDoc = {
    body: { textContent: 'Hệ thống đang bảo trì định kỳ máy chủ.' },
    querySelectorAll: sel => (sel.includes('.alert') ? [{ textContent: 'Hệ thống đang bảo trì định kỳ máy chủ.' }] : [])
  };
  const noticeRes = C.extractLmsEmptyPageReason(noticeDoc, 'https://learning2ne1.com/view/luyentap.php?id_learning_bit_khoa_hoc=31');
  assert.equal(noticeRes.kind, 'notice');
  assert.match(noticeRes.message, /bảo trì định kỳ/i);

  // Mini-Dock 1-line summary
  const nowMs = Date.parse('2026-12-05T15:00:00Z');
  const summary = C.formatMiniDockSummary({
    topicStats: {
      a: { have: 260, poolSize: 260 },
      b: { have: 87, poolSize: 87 },
      c: { have: 70, poolSize: 70 }
    },
    wakeAt: nowMs + 240000
  }, 417, nowMs);
  assert.match(summary, /QuizMaster · 417\/417 · Đang nghỉ 240s/);

  // Velocity Sparkline SVG
  const svg = C.renderVelocitySparklineSVG([10, 7, 4, 2, 1, 0]);
  assert.match(svg, /<svg[^>]*class="qm-velocity-svg"/);
  assert.match(svg, /<polyline/);
  assert.match(svg, /\+24 câu trong 6 lượt/);

  // #45 One-shot round-saved pulse helper (adds .is-round-saved and cleans up)
  const classes = new Set();
  const mockBanner = {
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      contains: c => classes.has(c)
    }
  };
  assert.equal(C.pulseRoundSaved(mockBanner, 100), true);
  assert.equal(classes.has('is-round-saved'), true);
  if (mockBanner._qmPulseTimer) clearTimeout(mockBanner._qmPulseTimer);
});

test('#9 4-tier Confidence Traffic-Light classifies green, blue, amber, and red accurately', () => {
  const ctx = loadContentBundle('https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31');
  const { classifyConfidence } = ctx.QuizHudHelpers;
  const Q = ctx.QuizCore;
  const V = ctx.QuizVerifier;

  const baseQ = {
    questionId: '9001',
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Tần số lấy mẫu tối thiểu theo định lý Nyquist cho tín hiệu 4 kHz là bao nhiêu?',
    options: ['4 kHz', '8 kHz', '16 kHz', '2 kHz'],
    sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31'
  };
  const qKey = Q.keyOf(baseQ);

  // None
  assert.equal(classifyConfidence(baseQ, null, { verifier: V, deduction: {} }).tier, 'none');

  // Green: server-verified
  const gServer = classifyConfidence(baseQ, { value: { choices: ['8 kHz'] }, by: 'server', locked: true }, { verifier: V, deduction: {} });
  assert.equal(gServer.tier, 'green');
  assert.equal(gServer.label, 'Đã chứng minh');

  // Green: % deduction provenTrue
  const sig8 = V.canonicalAnswer(baseQ, { choices: ['8 kHz'] });
  const gProven = classifyConfidence(
    { ...baseQ, questionId: '9002', question: 'Câu lý thuyết bất kỳ?' },
    { value: { choices: ['8 kHz'] }, by: 'gemini', locked: false },
    { verifier: V, deduction: { provenTrue: { [`site:learning2ne1.com:id:9002`]: { sig: sig8, value: { choices: ['8 kHz'] } } } } }
  );
  assert.equal(gProven.tier, 'green');

  // Green: exact math match
  const gMath = classifyConfidence(baseQ, { value: { choices: ['8 kHz'] }, by: 'gemini', locked: false }, { verifier: V, deduction: {} });
  assert.equal(gMath.tier, 'green');
  assert.equal(gMath.detail, 'Công thức');

  // Red: math mismatch
  const rMath = classifyConfidence(baseQ, { value: { choices: ['4 kHz'] }, by: 'gemini', locked: false }, { verifier: V, deduction: {} });
  assert.equal(rMath.tier, 'red');
  assert.equal(rMath.label, 'Cần kiểm tra');

  // Blue: dual-model critic agree >= 90
  const theoryQ = { ...baseQ, questionId: '9003', question: 'Khái niệm truyền thông đa phương tiện?', options: ['A', 'B', 'C', 'D'] };
  const bAgree = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'gemini', locked: false, verify: { verdict: 'agree', confidence: 94, crossModel: true } },
    { verifier: V, deduction: {} }
  );
  assert.equal(bAgree.tier, 'blue');
  assert.equal(bAgree.label, 'Đồng thuận AI');

  // Amber: single-model AI draft
  const aDraft = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'claude', locked: false },
    { verifier: V, deduction: {} }
  );
  assert.equal(aDraft.tier, 'amber');
  assert.equal(aDraft.label, 'Đáp án tạm');

  // Amber: agree but confidence < 90
  const aLowAgree = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'claude', locked: false, verify: { verdict: 'agree', confidence: 85, crossModel: true } },
    { verifier: V, deduction: {} }
  );
  assert.equal(aLowAgree.tier, 'amber');

  // Red: critic disagree (guess, NOT 100% proven wrong)
  const rDisagree = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'claude', locked: false, verify: { verdict: 'disagree', confidence: 92, crossModel: true } },
    { verifier: V, deduction: {} }
  );
  assert.equal(rDisagree.tier, 'red');
  assert.equal(Boolean(rDisagree.provenWrong), false);
  assert.equal(rDisagree.label, 'Cần kiểm tra');

  // Red: low confidence (guess, NOT 100% proven wrong)
  const rLowConf = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'claude', locked: false, verify: { verdict: 'agree', confidence: 60, crossModel: true } },
    { verifier: V, deduction: {} }
  );
  assert.equal(rLowConf.tier, 'red');
  assert.equal(Boolean(rLowConf.provenWrong), false);
  assert.equal(rLowConf.label, 'Cần kiểm tra');

  // Red: provenFalse match -> 100% Câu sai badge
  const sigA = V.canonicalAnswer(theoryQ, { choices: ['A'] });
  const rWrong = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'claude', locked: false },
    { verifier: V, deduction: { provenFalse: { [Q.keyOf(theoryQ)]: [{ sig: sigA, value: { choices: ['A'] } }] } } }
  );
  assert.equal(rWrong.tier, 'red');
  assert.equal(rWrong.provenWrong, true);
  assert.equal(rWrong.label, 'Câu sai');
  assert.equal(rWrong.detail, 'Chắc chắn 100%');

  // Red: conflicted ambiguity -> Cần kiểm tra (NOT Câu sai)
  const rConflicted = classifyConfidence(
    theoryQ,
    { value: { choices: ['A'] }, by: 'claude', locked: false },
    { verifier: V, deduction: { conflicted: { [Q.keyOf(theoryQ)]: [{ sig: sigA, reason: 'Mâu thuẫn' }] } } }
  );
  assert.equal(rConflicted.tier, 'red');
  assert.equal(Boolean(rConflicted.provenWrong), false);
  assert.equal(rConflicted.label, 'Cần kiểm tra');

  // v3.4.17: When another user locks a corrected answer (B) -> Câu sai badge clears even if A was in provenFalse or stale proven_wrong existed
  const lockedCorrect = classifyConfidence(
    theoryQ,
    { value: { choices: ['B'] }, by: 'user', locked: true, verify: { verdict: 'proven_wrong' } },
    { verifier: V, deduction: { provenFalse: { [Q.keyOf(theoryQ)]: [{ sig: sigA, value: { choices: ['A'] } }] } } }
  );
  assert.equal(Boolean(lockedCorrect.provenWrong), false);
  assert.notEqual(lockedCorrect.label, 'Câu sai');

  // v3.4.17: If the locked answer (B) is STILL proven wrong by the system % deduction -> Câu sai badge is re-assigned!
  const sigB = V.canonicalAnswer(theoryQ, { choices: ['B'] });
  const lockedStillWrong = classifyConfidence(
    theoryQ,
    { value: { choices: ['B'] }, by: 'user', locked: true },
    { verifier: V, deduction: { provenFalse: { [Q.keyOf(theoryQ)]: [{ sig: sigB, value: { choices: ['B'] } }] } } }
  );
  assert.equal(lockedStillWrong.tier, 'red');
  assert.equal(lockedStillWrong.provenWrong, true);
  assert.equal(lockedStillWrong.label, 'Câu sai');
  assert.ok(qKey);
});

test('#9 + v3.0.0 DOM marking: eliminated options + inline confidence badges keep stem/option textContent pure', () => {
  const ctx = loadContentBundle('https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31');
  const { markEliminatedOptionsInDOM, renderInlineConfidenceBadgesInDOM } = ctx.QuizHudHelpers;

  function makeNode(tag) {
    const attrs = new Map();
    const children = [];
    return {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      children,
      parentNode: null,
      nextSibling: null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      appendChild(child) { child.parentNode = this; children.push(child); return child; },
      replaceChildren() { children.length = 0; },
      closest: sel => (sel === '.form-ques' ? panel : null)
    };
  }

  function makeLabel(text, inputValue, checked = false) {
    const classes = new Set(['container']);
    const attrs = new Map();
    const input = { type: 'checkbox', value: inputValue, checked, disabled: false, name: 'ans_user0[]' };
    return {
      tagName: 'LABEL',
      textContent: text,
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      querySelector: sel => (sel.includes('checkbox') ? input : null),
      closest: sel => (sel === '.form-ques' ? panel : null),
      _input: input
    };
  }

  const lbl1 = makeLabel('Phương án sai', '30001', true);
  const lbl2 = makeLabel('Phương án đúng', '30002', false);
  const insertedNodes = [];
  const titleEl = {
    textContent: 'Câu 1: Chọn phương án đúng?',
    cloneNode: () => ({ textContent: 'Câu 1: Chọn phương án đúng?', querySelectorAll: () => [] }),
    closest: sel => (sel === '.form-ques' ? panel : null),
    nextSibling: lbl1,
    parentNode: {
      insertBefore(node) {
        node.parentNode = panel;
        insertedNodes.push(node);
        return node;
      }
    }
  };
  const idInput = { name: 'id0', value: '8890', closest: sel => (sel === '.form-ques' ? panel : null) };
  const panel = {
    closest: sel => (sel === '.form-ques' ? panel : null),
    querySelectorAll: sel => {
      if (sel.includes('.title')) return [titleEl];
      if (sel.includes('input[name]')) return [idInput];
      if (sel === '.qm-inline-conf-badge') return insertedNodes;
      if (sel === 'label') return [lbl1, lbl2];
      if (sel.includes('checkbox')) return [lbl1._input, lbl2._input];
      return [];
    }
  };
  lbl1._input.closest = sel => (sel === 'label' ? lbl1 : sel === '.form-ques' ? panel : null);
  lbl2._input.closest = sel => (sel === 'label' ? lbl2 : sel === '.form-ques' ? panel : null);

  const mockDoc = {
    createElement: tag => makeNode(tag),
    querySelectorAll: sel => (sel.includes('.form-ques') ? [panel] : [])
  };

  const deduction = {
    provenFalse: {
      'site:learning2ne1.com:id:8890': [{ sig: 'mc:phương án sai', value: { choices: ['Phương án sai'] } }]
    }
  };

  const pageUrl = 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31';
  const count = markEliminatedOptionsInDOM(mockDoc, pageUrl, deduction);
  assert.equal(count, 1);
  assert.equal(lbl1.classList.contains('qm-eliminated-opt'), true);
  assert.equal(lbl1.getAttribute('data-qm-eliminated-label'), 'Đã loại');
  assert.equal(lbl1.textContent, 'Phương án sai'); // textContent remains pure for QuizCore
  assert.equal(lbl1._input.checked, true); // form value NOT mutated
  assert.equal(lbl1._input.disabled, false); // input NOT disabled
  assert.equal(lbl2.classList.contains('qm-eliminated-opt'), false);

  const badgeCount = renderInlineConfidenceBadgesInDOM(mockDoc, pageUrl, {
    deduction,
    bankItemFor: () => null,
    khoAnswerFor: () => ({ value: { choices: ['Phương án đúng'] }, by: 'gemini', locked: false, verify: { verdict: 'agree', confidence: 93, crossModel: true } })
  });
  assert.equal(badgeCount, 1);
  assert.equal(insertedNodes.length, 1);
  assert.equal(insertedNodes[0].getAttribute('data-tier'), 'blue');
  assert.equal(titleEl.textContent, 'Câu 1: Chọn phương án đúng?'); // title text untouched!
});

test('#18 Lockout Budget Guard tracks consecutive <20% fails, resets on >=20%, and expires old fails', () => {
  const ctx = loadContentBundle();
  const lo = ctx.QuizCollector.lockout;
  const topicKey = 'learning2ne1.com:31';
  const baseTs = Date.parse('2026-12-05T12:00:00Z');
  const hour = 3600 * 1000;

  assert.equal(lo.PASS_PCT, 20);
  let log = {};
  // Old <20% attempt outside 12h window + recent 60% / 20% attempts are all SAFE
  log = lo.recordOutcomeInLog(log, { id: 'a0', topicKey, scorePct: 10, ts: baseTs - 13 * hour }, baseTs).log;
  log = lo.recordOutcomeInLog(log, { id: 'a1', topicKey, scorePct: 60, ts: baseTs - 6 * hour }, baseTs).log;
  log = lo.recordOutcomeInLog(log, { id: 'a1b', topicKey, scorePct: 20, ts: baseTs - 5.5 * hour }, baseTs).log;
  let st = lo.computeStatus(log, topicKey, baseTs);
  assert.equal(st.failCount, 0);
  assert.equal(st.passCount, 2);
  assert.equal(st.level, 'ok');

  // 1st consecutive <20% -> warn 1/3
  log = lo.recordOutcomeInLog(log, { id: 'a2', topicKey, scorePct: 10, ts: baseTs - 5 * hour }, baseTs).log;
  const dup = lo.recordOutcomeInLog(log, { id: 'a2', topicKey, scorePct: 10, ts: baseTs - 5 * hour }, baseTs);
  assert.equal(dup.added, false);

  st = lo.computeStatus(log, topicKey, baseTs);
  assert.equal(st.failCount, 1);
  assert.equal(st.remainingBudget, 2);
  assert.equal(st.level, 'warn');
  assert.equal(st.expiresInMs, 7 * hour);
  assert.match(lo.formatWarningText(st, 'Tổng quan'), /Cảnh báo mốc 20%:.*1\/3 lượt liên tiếp/);

  // 2nd consecutive <20% -> danger 2/3
  log = lo.recordOutcomeInLog(log, { id: 'a3', topicKey, scorePct: 0, ts: baseTs - 3 * hour }, baseTs).log;
  st = lo.computeStatus(log, topicKey, baseTs);
  assert.equal(st.failCount, 2);
  assert.equal(st.remainingBudget, 1);
  assert.equal(st.level, 'danger');
  assert.equal(st.expiresInMs, 7 * hour);
  assert.match(lo.formatWarningText(st, 'Tổng quan'), /Báo động đỏ mốc 20%:.*2\/3 lượt liên tiếp/);
  assert.match(lo.formatCountdown(st.expiresInMs), /^7g 00p 00s$/);

  // Achieving >=20% (e.g. 20% or 50%) immediately resets consecutive streak to 0!
  log = lo.recordOutcomeInLog(log, { id: 'a4', topicKey, scorePct: 20, ts: baseTs - 2 * hour }, baseTs).log;
  st = lo.computeStatus(log, topicKey, baseTs);
  assert.equal(st.failCount, 0);
  assert.equal(st.level, 'ok');

  // 3 consecutive <20% after reset -> danger 3/3 (remainingBudget 0)
  log = lo.recordOutcomeInLog(log, { id: 'a5', topicKey, scorePct: 10, ts: baseTs - 1.5 * hour }, baseTs).log;
  log = lo.recordOutcomeInLog(log, { id: 'a6', topicKey, scorePct: 0, ts: baseTs - 1 * hour }, baseTs).log;
  log = lo.recordOutcomeInLog(log, { id: 'a7', topicKey, scorePct: 10, ts: baseTs - 0.5 * hour }, baseTs).log;
  st = lo.computeStatus(log, topicKey, baseTs);
  assert.equal(st.failCount, 3);
  assert.equal(st.remainingBudget, 0);
  assert.equal(st.level, 'danger');
  assert.match(lo.formatWarningText(st, 'Tổng quan'), /Báo động đỏ mốc 20%:.*3\/3 lượt liên tiếp/);
});

test('#20 Multi-Course Profiles extracts and merges courses dynamically without overwriting real titles', () => {
  const ctx = loadContentBundle();
  const C = ctx.QuizCollector.courses;

  const makeLink = (href, text, cardHeading = '') => ({
    getAttribute: k => (k === 'href' ? href : ''),
    textContent: text,
    closest: () => (cardHeading ? { querySelector: () => ({ textContent: cardHeading }) } : null)
  });

  const myCoursesDoc = {
    title: 'Các khóa học của tôi',
    querySelectorAll: sel => (sel === 'a[href]' ? [
      makeLink('chude_8.html', 'Vào học', 'Truyền thông đa phương tiện'),
      makeLink('chude_12.html', 'Vào học', 'Công nghệ Web'),
      makeLink('chude_15.html', 'Lập trình mạng', '')
    ] : []),
    querySelector: () => null
  };
  const d1 = C.extractFromDocument(myCoursesDoc, 'https://learning2ne1.com/view/mycourses.html');
  assert.equal(d1.courses.length, 3);
  assert.equal(d1.courses.find(c => c.id === '12').title, 'Công nghệ Web');
  assert.equal(d1.courses.find(c => c.id === '15').title, 'Lập trình mạng');

  let store = C.mergeStore({}, d1, '2026-12-05T06:00:00Z');
  assert.equal(store.items['12'].url, 'https://learning2ne1.com/view/chude_12.html');

  const practiceDoc = {
    title: 'Luyện tập',
    querySelectorAll: () => [],
    querySelector: () => null
  };
  const d2 = C.extractFromDocument(practiceDoc, 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=12&id_learning_bit_khoa_hoc=77');
  assert.equal(d2.activeCourseId, '12');
  store = C.mergeStore(store, d2, '2026-12-05T06:05:00Z');
  assert.equal(store.activeCourseId, '12');
  assert.equal(store.items['12'].title, 'Công nghệ Web');
});

test('anti-slop, Low-RAM & safety audit: zero emojis, zero em/en-dashes, zero inline onclick, zero RAF loops, zero auto-submit POST', () => {
  const ownedFiles = [
    'extension/content.js',
    'extension/content.css',
    'extension/collector.js',
    'extension/popup.html',
    'extension/popup.js',
    'extension/manifest.json',
    'tools/safe_continuous_harvest.py'
  ];
  const emojiRe = /\p{Extended_Pictographic}/u;
  const dashRe = /[\u2013\u2014]/;

  for (const rel of ownedFiles) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.equal(emojiRe.test(src), false, `Found emoji in ${rel}`);
    assert.equal(dashRe.test(src), false, `Found em/en-dash in ${rel}`);
    assert.equal(/feTurbulence/i.test(src), false, `Found feTurbulence in ${rel}`);
    assert.equal(/requestAnimationFrame/i.test(src), false, `Found requestAnimationFrame in ${rel}`);
  }

  // Strict safety: content.js must NEVER send raw POST fetch; opt-in submit_practice is strictly scoped to /view/luyentap.php + score_luyen_tap
  const contentSrc = fs.readFileSync(path.join(rootDir, 'extension/content.js'), 'utf8');
  assert.equal(/method\s*:\s*['"]POST['"]/i.test(contentSrc), false, 'content.js must never send raw POST fetch');
  assert.match(contentSrc, /action === "submit_practice"[\s\S]*?luyentap\\\.php/);
  const harvestSrc = fs.readFileSync(path.join(rootDir, 'tools/safe_continuous_harvest.py'), 'utf8');
  assert.equal(/\.post\([^)]*score_luyen_tap|request\(\s*['"]POST['"][^)]*score_luyen_tap/i.test(harvestSrc), false, 'safe_continuous_harvest.py must never POST to score_luyen_tap');
});
