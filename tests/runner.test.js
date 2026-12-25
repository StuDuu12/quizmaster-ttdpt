'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = path.join(__dirname, '..');
const extDir = path.join(rootDir, 'extension');
const QuizRunner = require(path.join(extDir, 'runner-core.js'));
const QuizCore = require(path.join(extDir, 'quiz-core.js'));

describe('v3.4.0 QuizRunner core unit tests', () => {
  test('default state initializes all 3 HNUE topics (#31, #34, #45) and builds clean practice URLs', () => {
    const state = QuizRunner.createDefaultState();
    assert.equal(state.active, false);
    assert.equal(state.host, 'learning2ne1.com');
    assert.deepEqual(Object.keys(state.topics), ['31', '34', '45']);
    assert.equal(state.topics['31'].title, 'Tổng quan');
    assert.equal(state.topics['34'].title, 'XỬ LÝ DỮ LIỆU');
    assert.equal(state.topics['45'].title, 'XỬ LÝ DỮ LIỆU (BT)');
    assert.equal(
      QuizRunner.topicPracticeUrl(state.topics['31'], 'learning2ne1.com'),
      'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31&mode=BASIC'
    );
    assert.equal(
      QuizRunner.topicPracticeUrl('45', 'test.learning2ne1.com'),
      'https://test.learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=45&mode=BASIC'
    );
    // Rejects arbitrary non-LMS host
    assert.equal(QuizRunner.sanitizeHost('evil.example.com'), 'learning2ne1.com');
  });

  test('parseUrlInfo and classifyPageKind accurately identify practice, score, course, and login pages', () => {
    const p = QuizRunner.parseUrlInfo('https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC');
    assert.equal(p.pageKind, 'practice');
    assert.equal(p.bitId, '34');
    assert.equal(p.courseId, '8');
    assert.equal(p.topicKey, 'learning2ne1.com:34');

    const s = QuizRunner.parseUrlInfo('https://learning2ne1.com/view/show_score_lt.html');
    assert.equal(s.pageKind, 'score');

    const c = QuizRunner.parseUrlInfo('https://learning2ne1.com/view/chude_8.html');
    assert.equal(c.pageKind, 'course');
    assert.equal(c.courseId, '8');

    const l = QuizRunner.parseUrlInfo('https://learning2ne1.com/view/dangnhap.php');
    assert.equal(l.pageKind, 'login');
  });

  test('concurrent 3-tab pending attempts never overwrite or cross-contaminate each other', () => {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    let map = {};

    const snap31 = { id: 'att-a31', attemptId: '1001', topicKey: 'learning2ne1.com:31', at: iso, total: 10, items: [{ key: 'k31' }] };
    const snap34 = { id: 'att-a34', attemptId: '1002', topicKey: 'learning2ne1.com:34', at: iso, total: 10, items: [{ key: 'k34' }] };
    const snap45 = { id: 'att-a45', attemptId: '1003', topicKey: 'learning2ne1.com:45', at: iso, total: 10, items: [{ key: 'k45' }] };

    map = QuizRunner.upsertPendingAttempt(map, snap31, 101, now);
    map = QuizRunner.upsertPendingAttempt(map, snap34, 102, now + 50);
    map = QuizRunner.upsertPendingAttempt(map, snap45, 103, now + 100);

    // Resolve each by tabId, attemptId, or topicKey independently
    assert.equal(QuizRunner.resolvePendingAttempt(map, { tabId: 101 }, now + 500)?.id, 'att-a31');
    assert.equal(QuizRunner.resolvePendingAttempt(map, { attemptId: '1002' }, now + 500)?.id, 'att-a34');
    assert.equal(QuizRunner.resolvePendingAttempt(map, { topicKey: 'learning2ne1.com:45' }, now + 500)?.id, 'att-a45');

    // Marking Topic 31 recorded does NOT affect Topic 34 or Topic 45
    map = QuizRunner.markPendingAttemptRecorded(map, snap31, now + 600);
    assert.equal(QuizRunner.resolvePendingAttempt(map, { topicKey: 'learning2ne1.com:31', tabId: 101 }, now + 700), null);
    assert.equal(QuizRunner.resolvePendingAttempt(map, { topicKey: 'learning2ne1.com:34', tabId: 102 }, now + 700)?.id, 'att-a34');
    assert.equal(QuizRunner.resolvePendingAttempt(map, { topicKey: 'learning2ne1.com:45', tabId: 103 }, now + 700)?.id, 'att-a45');

    // Never returns another topic's entry when queried for an unknown topic
    assert.equal(QuizRunner.resolvePendingAttempt(map, { topicKey: 'learning2ne1.com:99' }, now + 700), null);
  });

  test('summarizeQuestions, shouldGuardLockout, computeTopicCoverage, and buildTiledWindowBounds work accurately', () => {
    const sum = QuizRunner.summarizeQuestions([
      { filled: true, tier: 'green' },
      { filled: true, tier: 'green' },
      { filled: true, tier: 'blue' },
      { filled: true, tier: 'amber' },
      { filled: false, tier: 'red' }
    ]);
    assert.deepEqual(sum, { total: 5, filled: 4, green: 2, blue: 1, amber: 1, red: 1, none: 0, safeScoreEst: 60 });

    assert.equal(QuizRunner.shouldGuardLockout({ failCount: 1 }, { pauseOnLockoutDanger: true }).guard, false);
    assert.equal(QuizRunner.shouldGuardLockout({ failCount: 2 }, { pauseOnLockoutDanger: true }).guard, true);
    assert.equal(QuizRunner.shouldGuardLockout({ failCount: 8 }, { pauseOnLockoutDanger: false }).guard, false);
    assert.equal(QuizRunner.shouldGuardLockout({ failCount: 8 }, {}).guard, false, 'Default must NOT block on local counter');

    // v1 -> v2 migration clears old pauseOnLockoutDanger and stale locked_guard pauses
    const migrated = QuizRunner.normalizeState({
      version: 1,
      pauseOnLockoutDanger: true,
      topics: { '31': { bitId: '31', phase: 'locked_guard', paused: true, pauseReason: 'old' } }
    });
    assert.equal(migrated.version, 2);
    assert.equal(migrated.pauseOnLockoutDanger, false);
    assert.equal(migrated.topics['31'].phase, 'idle');
    assert.equal(migrated.topics['31'].paused, false);

    // Real LMS lockout detector only triggers when 0 questions loaded + lock text present
    assert.equal(QuizRunner.detectLmsLockoutMessage('https://learning2ne1.com/view/luyentap.php', 'Bạn đã bị khóa 12 giờ do trượt 3 lần', 10), '');
    assert.ok(QuizRunner.detectLmsLockoutMessage('https://learning2ne1.com/view/luyentap.php', 'Thông báo: Bạn đã bị khóa 12 giờ, vui lòng quay lại sau', 0).includes('bị khóa 12 giờ'));

    const qs = [
      { questionId: '1', question: 'Q1', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31' },
      { questionId: '2', question: 'Q2', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31' },
      { questionId: '3', question: 'Q3', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34' }
    ];
    const answers = {
      [QuizCore.keyOf(qs[0])]: { value: { choices: ['A'] }, locked: true },
      [QuizCore.keyOf(qs[1])]: { value: { choices: ['B'] }, locked: false }
    };
    const cov31 = QuizRunner.computeTopicCoverage(qs, answers, '31', {}, QuizCore.keyOf);
    assert.deepEqual(cov31, { bitId: '31', total: 2, locked: 1, draft: 1, missing: 0, pctLocked: 50 });

    const rects = QuizRunner.buildTiledWindowBounds({ left: 0, top: 0, width: 1920, height: 1040 }, 3);
    assert.equal(rects.length, 3);
    assert.equal(rects[0].left, 0);
    assert.equal(rects[0].width, 640);
    assert.equal(rects[1].left, 640);
    assert.equal(rects[2].left, 1280);
    assert.equal(rects[0].width + rects[1].width + rects[2].width, 1920);
  });

  test('findContinuePracticeAction selects exact topic link and findSubmitButton ignores QuizMaster HUD', () => {
    const fakeLinks = [
      { getAttribute: () => 'luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31&mode=BASIC', textContent: 'Luyện tập lại' },
      { getAttribute: () => 'luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC', textContent: 'Tiếp tục luyện tập' }
    ];
    const doc = {
      querySelectorAll(sel) {
        if (sel === 'a[href]') return fakeLinks;
        return [
          { textContent: 'Nộp bài', closest: () => ({ id: 'qm-assistant-root' }) },
          { textContent: 'Nộp bài', closest: () => null, id: 'real-submit' }
        ];
      }
    };
    const found = QuizRunner.findContinuePracticeAction(doc, '34', 'fallback');
    assert.equal(found.kind, 'click_link');
    assert.equal(found.element, fakeLinks[1]);

    const sub = QuizRunner.findSubmitButton(doc);
    assert.equal(sub.id, 'real-submit');
    assert.equal(typeof QuizRunner.findPracticeForm, 'function');
  });
});

describe('v3.4.0 MV3 Service Worker 3-Topic Runner E2E orchestration', () => {
  function bootBackgroundHarness(opts = {}) {
    const storage = { ...(opts.initialStorage || {}) };
    const tabs = new Map();
    const windows = new Map();
    let nextTabId = 200;
    let nextWinId = 50;
    const sentToTabs = [];
    const notifications = [];
    let onMessageListener = null;
    let onRemovedListener = null;
    let onStartupListener = null;

    const chrome = {
      runtime: {
        onMessage: { addListener(fn) { onMessageListener = fn; } },
        onInstalled: { addListener() {} },
        onStartup: { addListener(fn) { onStartupListener = fn; } },
        getURL: p => `chrome-extension://test/${p}`
      },
      commands: { onCommand: { addListener() {} } },
      tabs: {
        onRemoved: { addListener(fn) { onRemovedListener = fn; } },
        onUpdated: { addListener() {} },
        async create(opts) {
          const id = nextTabId++;
          const tab = { id, windowId: opts.windowId || 1, url: opts.url, active: !!opts.active };
          tabs.set(id, tab);
          return tab;
        },
        async get(id) {
          if (!tabs.has(id)) throw new Error('No tab');
          return tabs.get(id);
        },
        async query() { return [...tabs.values()]; },
        async update(id, patch) {
          const t = tabs.get(id);
          if (!t) throw new Error('No tab');
          Object.assign(t, patch);
          return t;
        },
        async remove(id) { tabs.delete(id); },
        async sendMessage(tabId, msg) {
          sentToTabs.push({ tabId, msg });
          return { ok: true };
        }
      },
      windows: {
        async create(opts) {
          const id = nextWinId++;
          let tab = null;
          if (opts.tabId && tabs.has(opts.tabId)) {
            tab = tabs.get(opts.tabId);
            tab.windowId = id;
          } else {
            tab = await chrome.tabs.create({ url: opts.url, windowId: id, active: true });
          }
          const win = { id, left: opts.left, top: opts.top, width: opts.width, height: opts.height, tabs: [tab] };
          windows.set(id, win);
          return win;
        },
        async get(id) {
          return windows.get(id) || { id, tabs: [...tabs.values()].filter(t => t.windowId === id) };
        },
        async update(id, patch) {
          const w = windows.get(id) || { id };
          Object.assign(w, patch);
          windows.set(id, w);
          return w;
        }
      },
      alarms: { get: async () => null, create() {}, onAlarm: { addListener() {} } },
      storage: {
        local: {
          async get(keys) {
            if (!keys) return { ...storage };
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) if (k in storage) out[k] = storage[k];
            return out;
          },
          async set(obj) { Object.assign(storage, obj); },
          async remove(k) { delete storage[k]; }
        }
      },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
      contextMenus: { create() {}, removeAll(cb) { cb?.(); }, onClicked: { addListener() {} } },
      notifications: { create(id, opts, cb) { notifications.push({ id, ...opts }); cb?.(id); } },
      action: { setBadgeText() {}, setBadgeBackgroundColor() {} }
    };

    const ctx = {
      chrome,
      URL,
      URLSearchParams,
      console,
      setTimeout,
      clearTimeout,
      fetch: opts.fetch || (async () => ({ ok: true, json: async () => [] }))
    };
    ctx.globalThis = ctx;
    ctx.self = ctx;
    ctx.importScripts = (...names) => {
      for (const n of names) {
        vm.runInContext(fs.readFileSync(path.join(extDir, n), 'utf8'), ctx, { filename: n });
        if (n === 'config.js' && opts.config !== undefined) ctx.QM_WEB_CONFIG = opts.config;
      }
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(extDir, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });

    const send = (msg, sender = {}) => new Promise(resolve => {
      const keep = onMessageListener(msg, sender, resolve);
      if (!keep) resolve(undefined);
    });

    return {
      storage,
      tabs,
      windows,
      sentToTabs,
      notifications,
      send,
      triggerTabRemoved: id => onRemovedListener(id),
      triggerStartup: () => onStartupListener?.()
    };
  }

  test('starts 3 background tabs, auto-triggers fill_all, never auto-submits, advances after score, guards lockout, and tiles 3 windows', async () => {
    const h = bootBackgroundHarness();

    // 1. Start all 3 topics with 1s auto-next delay
    const started = await h.send({
      type: 'quizmaster_runner_start',
      settings: { host: 'learning2ne1.com', autoAdvanceAfterScore: true, autoNextDelaySec: 1 }
    });
    assert.equal(started.ok, true);
    assert.equal(started.startedCount, 3);
    assert.equal(h.tabs.size, 3);
    for (const tab of h.tabs.values()) {
      assert.equal(tab.active, false, 'Runner tabs should open in background so user stays on 3-Screen Monitor');
    }

    const tab31Id = started.state.topics['31'].tabId;
    const tab34Id = started.state.topics['34'].tabId;
    assert.ok(Number.isInteger(tab31Id));
    assert.ok(Number.isInteger(tab34Id));

    // 2. Topic 31 loads luyentap.php -> runner replies fill_all
    const hello31 = await h.send({
      type: 'quizmaster_runner_hello',
      url: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=31&mode=BASIC'
    }, { tab: { id: tab31Id, windowId: 1 } });
    assert.equal(hello31.managed, true);
    assert.equal(hello31.command, 'fill_all');

    // 3. Topic 31 finishes filling 10/10 -> ready_review (autoSubmit defaults to OFF, so NEVER auto-submits!)
    const ready31 = await h.send({
      type: 'quizmaster_runner_report',
      event: 'ready_review',
      bitId: '31',
      pageKind: 'practice',
      timerText: '04:41',
      fillProgress: { done: 10, total: 10 },
      questions: Array.from({ length: 10 }, (_, i) => ({
        index: i + 1,
        questionId: String(8800 + i),
        stem: `Question ${i + 1}`,
        filled: true,
        tier: i < 9 ? 'green' : 'blue'
      }))
    }, { tab: { id: tab31Id, windowId: 1 } });
    assert.equal(ready31.state.autoSubmit, false, 'autoSubmit must default to OFF');
    assert.equal(ready31.state.topics['31'].phase, 'ready_review');
    assert.equal(ready31.state.topics['31'].summary.safeScoreEst, 100);
    assert.equal(h.sentToTabs.some(x => x.msg?.action === 'submit_practice'), false, 'Runner must NOT auto-submit when toggle is OFF');

    // 3b. Toggle autoSubmit ON while Topic 31 is already ready_review -> schedules submit_practice
    const onAuto = await h.send({
      type: 'quizmaster_runner_update_settings',
      settings: { autoSubmit: true, autoSubmitDelaySec: 2 }
    });
    assert.equal(onAuto.state.autoSubmit, true);
    assert.equal(onAuto.state.topics['31'].phase, 'submitting');
    assert.ok(onAuto.state.topics['31'].nextSubmitAt > Date.now());

    // 3c. Toggle autoSubmit OFF before delay fires -> cancels pending timer and reverts to ready_review
    const offAuto = await h.send({
      type: 'quizmaster_runner_update_settings',
      settings: { autoSubmit: false }
    });
    assert.equal(offAuto.state.autoSubmit, false);
    assert.equal(offAuto.state.topics['31'].phase, 'ready_review');
    assert.equal(offAuto.state.topics['31'].nextSubmitAt, 0);

    // 3d. Re-enable autoSubmit ON and verify submit_practice fires cleanly after 2s
    await h.send({
      type: 'quizmaster_runner_update_settings',
      settings: { autoSubmit: true, autoSubmitDelaySec: 2 }
    });
    await new Promise(r => setTimeout(r, 2150));
    const submitCmd = h.sentToTabs.find(x => x.tabId === tab31Id && x.msg?.action === 'submit_practice');
    assert.ok(submitCmd, 'Runner should emit submit_practice when autoSubmit toggle is ON');
    await h.send({ type: 'quizmaster_runner_update_settings', settings: { autoSubmit: false } });

    // 4. User manually clicks Submit -> score_recorded 100% (+5 newly locked) -> advances after 1s
    const scored31 = await h.send({
      type: 'quizmaster_runner_report',
      event: 'score_recorded',
      bitId: '31',
      pageKind: 'score',
      scorePct: 100,
      correct: 10,
      total: 10,
      newlyLocked: 5,
      newlyFlaggedWrong: 0
    }, { tab: { id: tab31Id, windowId: 1 } });
    assert.equal(scored31.state.topics['31'].roundsCompleted, 1);
    assert.equal(scored31.state.topics['31'].totalNewlyLocked, 5);
    assert.equal(scored31.state.topics['31'].phase, 'advancing');

    await new Promise(r => setTimeout(r, 1150));
    const continueCmd = h.sentToTabs.find(x => x.tabId === tab31Id && x.msg?.action === 'continue_practice');
    assert.ok(continueCmd, 'Runner should send continue_practice command after polite delay');

    // 5. Even with 8/3 local fails, default runner keeps running until LMS actually locks the topic
    const now = Date.now();
    h.storage.quizmaster_lockout_log = {
      'learning2ne1.com:34': Array.from({ length: 8 }, (_, idx) => ({
        id: `f${idx}`, topicKey: 'learning2ne1.com:34', ts: now - (idx + 1) * 10000, scorePct: 10, passed: false
      }))
    };
    const stillRunning34 = await h.send({
      type: 'quizmaster_runner_report',
      event: 'score_recorded',
      bitId: '34',
      pageKind: 'score',
      scorePct: 60,
      correct: 6,
      total: 10,
      newlyLocked: 0,
      newlyFlaggedWrong: 1
    }, { tab: { id: tab34Id, windowId: 1 } });
    assert.equal(stillRunning34.state.topics['34'].phase, 'advancing', 'Default must keep running even when local failCount >= 2');
    assert.equal(stillRunning34.state.topics['34'].paused, false);

    // 5b. Only when LMS itself shows real lock message (0 questions) does that topic pause as lms_locked
    const lockedByLms34 = await h.send({
      type: 'quizmaster_runner_hello',
      url: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC',
      questionCount: 0,
      bodySnippet: 'Thông báo: Bạn đang bị khóa luyện tập 12 giờ, vui lòng quay lại sau.'
    }, { tab: { id: tab34Id, windowId: 1 } });
    assert.equal(lockedByLms34.command, 'none');
    const stAfterLock = await h.send({ type: 'quizmaster_runner_get_state' });
    assert.equal(stAfterLock.state.topics['34'].phase, 'lms_locked');
    assert.equal(stAfterLock.state.topics['34'].paused, true);
    assert.equal(stAfterLock.state.topics['31'].paused, false, 'Other topics must stay active');

    // 6. Tile 3 windows side-by-side
    const tiled = await h.send({
      type: 'quizmaster_runner_tile_windows',
      workArea: { left: 0, top: 0, width: 1500, height: 900 }
    });
    assert.equal(tiled.ok, true);
    assert.equal(h.windows.size, 3);
    const winWidths = [...h.windows.values()].map(w => w.width);
    assert.deepEqual(winWidths, [500, 500, 500]);

    // 7. Stop runner & tab removal cleanup
    await h.send({ type: 'quizmaster_runner_stop' });
    h.triggerTabRemoved(tab31Id);
    await new Promise(r => setTimeout(r, 40));
    const after = await h.send({ type: 'quizmaster_runner_get_state' });
    assert.equal(after.state.active, false);
    assert.equal(after.state.topics['31'].tabId, null);
    assert.equal(after.runnerApiVersion, '3.4.68');
    const probeUpd = await h.send({ type: 'quizmaster_runner_update_settings', settings: { probeMode: true } });
    assert.equal(probeUpd.ok, true);
    assert.equal(probeUpd.state.probeMode, true, 'probeMode setting must persist cleanly');

    // 7b. "Tiếp tục LT" re-arms a stopped runner so the opened practice page auto-fills and submits
    const stoppedState = await h.send({ type: 'quizmaster_runner_get_state' });
    assert.equal(stoppedState.state.active, false);
    const contRes = await h.send({ type: 'quizmaster_runner_topic_action', bitId: '45', action: 'continue' });
    assert.equal(contRes.ok, true);
    assert.equal(contRes.state.active, true, 'continue must re-activate the runner');
    assert.equal(contRes.state.topics['45'].enabled, true);
    assert.equal(contRes.state.topics['45'].paused, false);

    // 8. Per-topic hunt_topic isolates ONLY topic #34 (pauses #31 & #45) and pin_question/unpin_question works
    const huntRes = await h.send({ type: 'quizmaster_runner_topic_action', bitId: '34', action: 'hunt_topic', questionKey: 'site:learning2ne1.com:id:4005' });
    assert.equal(huntRes.ok, true);
    assert.equal(huntRes.state.probeMode, true);
    assert.equal(huntRes.state.topics['34'].paused, false);
    assert.equal(huntRes.state.topics['34'].targetQuestionKey, 'site:learning2ne1.com:id:4005');
    assert.equal(huntRes.state.topics['31'].paused, true);
    assert.equal(huntRes.state.topics['45'].paused, true);
    const unpinRes = await h.send({ type: 'quizmaster_runner_topic_action', bitId: '34', action: 'unpin_question' });
    assert.equal(unpinRes.ok, true);
    assert.equal(unpinRes.state.topics['34'].targetQuestionKey, '');
  });

  test('Background SW auto-joins QM_WEB_CONFIG.defaultGroup on fresh browser profile and handles quizmaster_sync_if_stale', async () => {
    const fetchLog = [];
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      const method = String(init.method || 'GET').toUpperCase();
      fetchLog.push({ url: u, method, group: init.headers?.['x-group-code'] || '' });
      if (method === 'GET' && u.includes('/rest/v1/kho_items')) {
        if (/[?&]limit=1(?:&|$)/.test(u)) {
          return {
            ok: true,
            json: async () => [{ key: 'id:sync-q1' }],
            headers: { get: k => (String(k).toLowerCase() === 'content-range' ? '0-0/1' : null) }
          };
        }
        return {
          ok: true,
          json: async () => [{
            key: 'id:sync-q1',
            q: { questionId: 'sync-q1', type: 'multiplechoice', selectionMode: 'single', question: 'Synced Q?', options: ['A', 'B'] },
            a: { value: { choices: ['A'] }, by: 'user', locked: true, rev: 1, at: '2026-12-11T00:00:00Z' },
            s: null,
            updated_at: '2026-12-11T00:00:00Z'
          }],
          headers: { get: () => null }
        };
      }
      return { ok: true, json: async () => null, headers: { get: () => null } };
    };

    const h = bootBackgroundHarness({
      config: {
        url: 'https://demo.supabase.co',
        anonKey: 'sb_publishable_demo',
        defaultGroup: 'kho-test-sync-01',
        defaultRole: 'editor'
      },
      fetch: mockFetch
    });

    // 1. Fresh browser profile (quizmaster_sync empty): quizmaster_sync_if_stale must auto-join & pull
    const res1 = await h.send({ type: 'quizmaster_sync_if_stale', maxAgeMs: 25000 });
    assert.equal(res1.ok, true);
    assert.equal(res1.pulled, 1);
    assert.equal(h.storage.quizmaster_sync?.enabled, true);
    assert.equal(h.storage.quizmaster_sync?.group, 'kho-test-sync-01');
    assert.equal(h.storage.quizmaster_sync?.role, 'editor');
    assert.ok(h.storage.quizmaster_raw_bank?.['id:sync-q1'], 'Pulled question must be stored in local raw bank');
    assert.ok(fetchLog.some(f => f.group === 'kho-test-sync-01'));

    // 2. Subsequent stale check within maxAgeMs skips redundant network pull
    const countBefore = fetchLog.length;
    const res2 = await h.send({ type: 'quizmaster_sync_if_stale', maxAgeMs: 25000 });
    assert.equal(res2.ok, true);
    assert.equal(res2.fresh, true);
    assert.equal(fetchLog.length, countBefore);

    // 3. Custom saved.group or leftDefault: true must NEVER be overwritten by defaultGroup
    const customHarness = bootBackgroundHarness({
      config: {
        url: 'https://demo.supabase.co',
        anonKey: 'sb_publishable_demo',
        defaultGroup: 'kho-test-sync-01',
        defaultRole: 'editor'
      },
      initialStorage: {
        quizmaster_sync: { url: 'https://demo.supabase.co', anonKey: 'sb_publishable_demo', group: 'kho-custom-9999', enabled: true, role: 'owner' }
      },
      fetch: async (url, init = {}) => {
        fetchLog.push({ url: String(url), method: String(init.method || 'GET'), group: init.headers?.['x-group-code'] || '' });
        return { ok: true, json: async () => [], headers: { get: () => null } };
      }
    });
    const resCustom = await customHarness.send({ type: 'quizmaster_sync_if_stale', maxAgeMs: 0 });
    assert.equal(resCustom.ok, true);
    assert.equal(customHarness.storage.quizmaster_sync.group, 'kho-custom-9999');

    const leftHarness = bootBackgroundHarness({
      config: {
        url: 'https://demo.supabase.co',
        anonKey: 'sb_publishable_demo',
        defaultGroup: 'kho-test-sync-01',
        defaultRole: 'editor'
      },
      initialStorage: {
        quizmaster_sync: { url: 'https://demo.supabase.co', anonKey: 'sb_publishable_demo', group: '', enabled: false, leftDefault: true }
      }
    });
    const resLeft = await leftHarness.send({ type: 'quizmaster_sync_if_stale', maxAgeMs: 0 });
    assert.equal(resLeft.skipped, true);
    assert.equal(leftHarness.storage.quizmaster_sync.group, '');
  });

  test('Background SW without config.js (cloned repo) fetches the default Kho preset from the deploy and auto-joins', async () => {
    const hostPerm = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'manifest.json'), 'utf8')).host_permissions;
    assert.ok(hostPerm.includes('https://quizmaster-ttdpt.vercel.app/*'), 'manifest must allow fetching the deploy preset');
    const seen = [];
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      seen.push(u);
      if (u === 'https://quizmaster-ttdpt.vercel.app/config.js') {
        return { ok: true, text: async () => 'globalThis.QM_WEB_CONFIG = {"url": "https://demo.supabase.co", "anonKey": "sb_publishable_demo", "defaultGroup": "kho-test-sync-01", "defaultRole": "editor"};' };
      }
      if (u.includes('/rest/v1/kho_items')) return { ok: true, json: async () => [], headers: { get: () => (/limit=1/.test(u) ? '0-0/0' : null) } };
      return { ok: true, json: async () => null, headers: { get: () => null } };
    };
    const h = bootBackgroundHarness({ config: {}, fetch: mockFetch });
    const res = await h.send({ type: 'quizmaster_sync_if_stale', maxAgeMs: 0 });
    assert.equal(res.ok, true);
    assert.equal(h.storage.quizmaster_sync?.group, 'kho-test-sync-01');
    assert.equal(h.storage.quizmaster_sync?.url, 'https://demo.supabase.co');
    assert.equal(h.storage.qm_remote_preset?.url, 'https://demo.supabase.co');
    const pre = await h.send({ type: 'quizmaster_ensure_preset' });
    assert.equal(pre.preset.defaultGroup, 'kho-test-sync-01');
    // an extension that already has its own (different) config can still ask for the shared preset explicitly
    const other = bootBackgroundHarness({ config: { url: 'https://old.supabase.co', anonKey: 'sb_publishable_old', defaultGroup: 'kho-old-0000-0001' }, fetch: mockFetch });
    const shared = await other.send({ type: 'quizmaster_shared_preset' });
    assert.equal(shared.ok, true);
    assert.equal(shared.preset.url, 'https://demo.supabase.co');
    assert.equal(other.storage.quizmaster_sync?.url, undefined, 'asking for the shared preset must not change local settings');
    // a hostile or malformed preset must never be accepted
    const bad = bootBackgroundHarness({ config: {}, fetch: async () => ({ ok: true, text: async () => 'globalThis.QM_WEB_CONFIG = {"url": "https://evil.example.com", "anonKey": "sb_publishable_x", "defaultGroup": "kho-test-sync-01"};' }) });
    const badPre = await bad.send({ type: 'quizmaster_ensure_preset' });
    assert.ok(!badPre.preset?.url, 'non-supabase URL must be rejected');
  });

  test('Background SW record_attempt immediately unlocks a math-locked or user-locked answer proven wrong', async () => {
    const h = bootBackgroundHarness();
    const q1 = { questionId: '991', type: 'fill', blankCount: 1, question: 'Q1', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC' };
    const q2 = { questionId: '992', type: 'fill', blankCount: 1, question: 'Q2', sourceUrl: 'https://learning2ne1.com/view/luyentap.php?id_khoa_hoc=8&id_learning_bit_khoa_hoc=34&mode=BASIC' };
    h.storage.quizmaster_raw_bank = { 'id:991': q1, 'id:992': q2 };
    h.storage.quizmaster_ai_answers = {
      'id:991': { value: { blanks: ['10'] }, by: 'user', locked: true, provenBy: 'math', rev: 2 },
      'id:992': { value: { blanks: ['130'] }, by: 'user', locked: true, provenBy: 'math', proofReason: 'Old', rev: 3 }
    };

    // Attempt with 0% on q2 (0/1) directly proves 130 wrong -> must unlock immediately!
    const res = await h.send({
      type: 'quizmaster_record_attempt',
      attempt: {
        id: 'att-unlock-1',
        total: 1,
        correct: 0,
        scorePct: 0,
        items: [{ key: 'id:992', value: { blanks: ['130'] }, sig: 'fill:130' }]
      }
    });
    assert.equal(res.ok, true);
    // 992 bị chứng minh sai; 991 chỉ được chốt bằng suy luận (không có lượt đúng toàn bộ) nên cũng bị gỡ chốt.
    assert.equal(res.newlyUnlocked, 2);
    assert.equal(h.storage.quizmaster_ai_answers['id:991'].locked, false);
    const updated = h.storage.quizmaster_ai_answers['id:992'];
    assert.equal(updated.locked, false, 'Proven-wrong answer must be unlocked immediately');
    assert.equal(updated.provenBy, undefined, 'provenBy must be stripped');
    assert.equal(updated.verify?.verdict, 'proven_wrong');
    assert.equal(updated.rev, 4);

    // saveDraft guard: attempting to save locked=true with verdict=proven_wrong must force locked=false
    const saved = await h.send({
      type: 'quizmaster_ai_save',
      key: 'id:992',
      draft: { value: { blanks: ['130'] }, by: 'user', locked: true, provenBy: 'math', verify: { verdict: 'proven_wrong', confidence: 100 } }
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.draft.locked, false, 'saveDraft invariant guard must forbid locking proven_wrong');
    assert.equal(saved.draft.provenBy, undefined);
  });

  test('HTML, CSS, and web-bridge security/Low-RAM audits pass cleanly', () => {
    const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    assert.match(indexHtml, /id="btn-mode-runner"/);
    assert.match(indexHtml, /id="runner-section"/);
    assert.match(indexHtml, /id="runner-screens-grid"/);
    assert.match(indexHtml, /id="runner-tile-windows"/);
    assert.match(indexHtml, /id="runner-auto-submit"/);
    assert.match(indexHtml, /id="runner-submit-delay"/);
    assert.match(indexHtml, /id="runner-feedback-bar"/);
    assert.match(indexHtml, /id="runner-reload-ext"/);
    assert.match(indexHtml, /id="runner-reconnect-bridge"/);
    assert.match(indexHtml, /<script src="runner-core\.js"><\/script>/);
    assert.equal(/\son[a-z]+\s*=/i.test(indexHtml), false, 'index.html must remain 100% MV3 CSP clean');

    const bridgeSrc = fs.readFileSync(path.join(extDir, 'web-bridge.js'), 'utf8');
    assert.match(bridgeSrc, /ALLOWED_TYPES/);
    assert.match(bridgeSrc, /qmExtBridge/);
    assert.match(bridgeSrc, /bank_updated/);
    assert.equal(/quizmaster_ai_ask|quizmaster_sync_now/.test(bridgeSrc), false, 'web-bridge.js must only allowlist runner commands');
    assert.match(bridgeSrc, /'quizmaster_record_diag'/, 'web page must be able to read the recording log');
    assert.match(fs.readFileSync(path.join(extDir, 'background.js'), 'utf8'), /message\?\.type === 'quizmaster_record_diag'/);

    const css = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8');
    const opens = (css.match(/\{/g) || []).length;
    const closes = (css.match(/\}/g) || []).length;
    assert.equal(opens, closes, `Unbalanced braces in style.css: ${opens} vs ${closes}`);
    assert.match(css, /\.kho-verify-stack\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/, '.kho-verify-stack must use minmax(0, 1fr) to prevent card blowout');
    assert.match(css, /\.bank-source-columns\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/, '.bank-source-columns must clamp both match columns with minmax(0, 1fr)');
    assert.match(css, /\.kho-elim-details\s*\{/, 'Missing collapsible .kho-elim-details styling');
    const runnerCssStart = css.indexOf('.runner-section {');
    assert.ok(runnerCssStart > 0, 'Missing .runner-section block in style.css');
    const runnerCss = css.slice(runnerCssStart);
    assert.equal(/will-change/i.test(runnerCss), false, 'Forbidden will-change in runner CSS');
    assert.equal(/feTurbulence/i.test(runnerCss), false, 'Forbidden feTurbulence in runner CSS');
    assert.equal(/backdrop-filter/i.test(runnerCss), false, 'Forbidden backdrop-filter in runner CSS');
    assert.equal(/animation[^;{}]*infinite/i.test(runnerCss), false, 'Forbidden infinite animation in runner CSS');
  });
});
