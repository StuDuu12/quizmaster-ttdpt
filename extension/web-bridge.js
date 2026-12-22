/* QuizMaster Web-to-Extension Bridge (allowlisted runner control for quizmaster-ttdpt.vercel.app) */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  if (!/^(?:quizmaster-ttdpt(?:-[a-z0-9-]+)?\.vercel\.app|127\.0\.0\.1|localhost)$/i.test(window.location.hostname || '')) return;

  const BRIDGE_SOURCE = 'quizmaster-ext-bridge';
  const WEB_SOURCE = 'quizmaster-web-runner';
  const ALLOWED_TYPES = new Set([
    'quizmaster_runner_get_state',
    'quizmaster_runner_start',
    'quizmaster_runner_stop',
    'quizmaster_runner_topic_action',
    'quizmaster_runner_tile_windows',
    'quizmaster_runner_update_settings',
    'quizmaster_runner_reset_stats',
    'quizmaster_record_diag'
  ]);

  function getExtVersion() {
    try { return chrome.runtime.getManifest?.()?.version || ''; } catch { return ''; }
  }

  function markDomReady() {
    try {
      const root = document.documentElement;
      if (root) root.dataset.qmExtBridge = getExtVersion() || 'ready';
    } catch {}
  }

  function postToPage(payload) {
    try {
      window.postMessage({ source: BRIDGE_SOURCE, ...payload }, window.location.origin);
    } catch {}
  }

  function announceReady() {
    markDomReady();
    postToPage({ type: 'ready', version: getExtVersion() });
  }

  window.addEventListener('message', event => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== WEB_SOURCE) return;
    if (data.type === 'ping') {
      announceReady();
      return;
    }
    const reqId = data.reqId;
    const msg = data.payload;
    if (!reqId || !msg || typeof msg.type !== 'string' || !ALLOWED_TYPES.has(msg.type)) {
      if (reqId) postToPage({ type: 'response', reqId, response: { ok: false, error: 'Lệnh không được phép.' } });
      return;
    }
    try {
      chrome.runtime.sendMessage(msg, response => {
        const err = chrome.runtime?.lastError?.message;
        postToPage({
          type: 'response',
          reqId,
          response: err
            ? { ok: false, staleSw: /Receiving end|port closed|invalidated/i.test(err), error: err }
            : (response || { ok: false, staleSw: true, error: 'Tiện ích nền chưa phản hồi. Hãy bấm Reload tiện ích trong chrome://extensions rồi F5 trang này.' })
        });
      });
    } catch (error) {
      const em = String(error?.message || error);
      postToPage({
        type: 'response',
        reqId,
        response: { ok: false, staleSw: /invalidated/i.test(em), error: em }
      });
    }
  });

  if (chrome.storage?.onChanged?.addListener) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.quizmaster_practice_runner || changes.quizmaster_lockout_log) {
        postToPage({
          type: 'state_changed',
          runner: changes.quizmaster_practice_runner?.newValue || null,
          lockout: changes.quizmaster_lockout_log?.newValue || null
        });
      }
      if (changes.quizmaster_ai_answers || changes.quizmaster_attempts || changes.quizmaster_deduction) {
        postToPage({ type: 'bank_updated' });
      }
      if (changes.quizmaster_record_log || changes.quizmaster_attempts) postToPage({ type: 'diag_changed' });
    });
  }

  announceReady();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', announceReady, { once: true });
  }
  window.addEventListener('load', announceReady, { once: true });
})();
