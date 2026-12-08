/* Rate limiting controls request timing; it never tries to bypass access controls. */
(function (root) {
  'use strict';
  async function withTimeout(promise, ms = 15000, message = 'Tiện ích không phản hồi. Hãy tải lại tiện ích và tab đang mở.') {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]);
    } finally { clearTimeout(timer); }
  }
  function applyRestSettings(state, settings, now = Date.now()) {
    const cycleRestMs = Math.max(60000, Math.min(7200000, Number(settings.cycleRestMs) || 900000));
    state.settings = { ...state.settings, cycleRestMs, continuous: !!settings.continuous };
    if (state.wakeKind === 'cycle' && state.wakeAt > now) {
      const started = state.wakeStartedAt ?? now;
      state.wakeAt = settings.continuous ? Math.max(now, started + cycleRestMs) : now;
      state.wakeReason = settings.continuous ? `Nghỉ giữa chu kỳ (${cycleRestMs / 60000} phút)` : 'Đã tắt lặp chu kỳ';
    }
  }
  function retryDelay(value, attempt = 0, now = Date.now()) {
    const fallback = Math.min(900000, 30000 * 2 ** attempt);
    if (!value) return fallback;
    const seconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
    return Math.max(fallback, Number.isFinite(seconds) ? seconds : 0);
  }
  function createClient(options = {}) {
    const clock = options.now || Date.now;
    const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const random = options.random || Math.random;
    const fetcher = options.fetch || root.fetch.bind(root);
    const interval = Math.max(2500, Number(options.intervalMs) || 8000);
    const jitterSpan = interval < 5000 ? 800 : 3000;
    let lastResponse = options.lastResponse ?? null, blockedUntil = Number(options.blockedUntil) || 0;
    let activeController = null, cancelled = false;
    async function request(url, init = {}) {
      cancelled = false;
      const method = (init.method || 'GET').toUpperCase();
      let waitReason = 'Chờ trước yêu cầu tiếp theo';
      for (let attempt = 0; ; attempt++) {
        const due = Math.max(blockedUntil, lastResponse === null ? 0 : lastResponse + interval + Math.floor(random() * jitterSpan));
        if (due > clock()) await sleep(due - clock(), waitReason);
        if (cancelled) throw new Error('Đã dừng theo yêu cầu.');
        await options.onAttempt?.({ url: String(url), method, attempt });
        if (cancelled) throw new Error('Đã dừng theo yêu cầu.');
        const controller = new AbortController();
        activeController = controller;
        const timeout = setTimeout(() => controller.abort(), 30000);
        let res, html, transportError;
        try {
          res = await fetcher(url, { ...init, credentials: 'same-origin', signal: controller.signal });
          html = await res.text();
        } catch (err) { transportError = err; }
        finally { clearTimeout(timeout); activeController = null; lastResponse = clock(); }
        await options.onResponse?.(lastResponse, { url: String(url), method, attempt, status: res?.status || (res?.ok ? 200 : null), error: transportError?.message });
        if (cancelled) throw new Error('Đã dừng theo yêu cầu; không tự gửi lại yêu cầu vừa hủy.');
        const challenge = /<title[^>]*>\s*(?:Just a moment|Access denied|Verify you are human)/i.test(html || '') || /(?:class=["'][^"']*g-recaptcha|h-captcha-response|challenge-platform\/)/i.test(html || '');
        if (transportError || res.status === 429 || res.status >= 500) {
          blockedUntil = Math.max(blockedUntil, clock() + retryDelay(res?.headers?.get('Retry-After'), attempt, clock()));
          await options.onThrottle?.(blockedUntil);
          waitReason = `Máy chủ ${res?.status || 'mất kết nối'}; chờ thử lại ${attempt + 1}/3`;
          if (challenge) throw new Error('Trang yêu cầu xác minh truy cập. Đã dừng để bạn xử lý trực tiếp.');
          // Replaying a timed-out POST may submit an exam twice.
          if (method === 'GET' && attempt < 3) continue;
          const error = new Error(method === 'POST' ? 'Chưa rõ kết quả nộp bài; đã lưu tiến độ và không gửi lại POST.' : `Máy chủ chưa sẵn sàng (${res?.status || 'mất kết nối'}). Hãy tiếp tục sau thời gian nghỉ.`);
          error.code = 'RETRY_LATER'; throw error;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}. Đã dừng yêu cầu tự động.`);
        if (res.url && new URL(res.url).origin !== new URL(url).origin) throw new Error('Trang chuyển sang tên miền khác; đã dừng.');
        if (/\/dangnhap(?:\.|\/|$)/i.test(res.url || '') || /<input\b[^>]*type=["']?password/i.test(html)) throw new Error('Phiên đăng nhập hết hạn. Đăng nhập lại rồi bấm Tiếp tục.');
        if (/<title[^>]*>\s*(?:Just a moment|Access denied|Verify you are human)/i.test(html) || /(?:class=["'][^"']*g-recaptcha|h-captcha-response|challenge-platform\/)/i.test(html)) throw new Error('Trang yêu cầu xác minh truy cập. Đã dừng để bạn xử lý trực tiếp.');
        return { html, url: res.url || String(url) };
      }
    }
    return { request, cancel() { cancelled = true; activeController?.abort(); }, get blockedUntil() { return blockedUntil; }, set blockedUntil(value) { blockedUntil = Math.max(blockedUntil, Number(value) || 0); } };
  }
  const api = { retryDelay, createClient, withTimeout, applyRestSettings };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuizScanPolicy = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
