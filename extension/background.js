/* All extension bank writes share one queue, including popup and practice tabs. */
importScripts('config.js', 'syllabus_data.js', 'quiz-core.js', 'db.js', 'qr-svg.js', 'verifier.js', 'ai.js', 'sync.js', 'runner-core.js');
try {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false })?.catch?.(() => {});
} catch {}
let bankWrites = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (['quizmaster_scan_acquire', 'quizmaster_scan_release', 'quizmaster_scan_pacing'].includes(message?.type)) {
    bankWrites = bankWrites.then(async () => {
      if (!sender.tab?.id || !/^https?:\/\/(?:[a-z0-9-]+\.)?learning2ne1\.com\//i.test(sender.url || '')) throw new Error('Nguồn phiên quét không hợp lệ.');
      const data = await chrome.storage.local.get(['quizmaster_scan_owner', 'quizmaster_scan_cooldown']);
      const owner = data.quizmaster_scan_owner;
      if (message.type === 'quizmaster_scan_acquire') {
        if (owner && owner.tabId !== sender.tab.id) {
          let exists = false;
          try { await chrome.tabs.get(owner.tabId); exists = true; } catch {}
          if (exists) throw new Error('Một tab khác đang quét. Hãy dừng phiên đó trước khi quét trang chính hoặc trang test.');
        }
        await chrome.storage.local.set({ quizmaster_scan_owner: { tabId: sender.tab.id, token: message.token } });
        respond({ ok: true, cooldown: data.quizmaster_scan_cooldown || 0 });
      } else if (owner?.token === message.token && owner.tabId === sender.tab.id) {
        if (message.type === 'quizmaster_scan_release') await chrome.storage.local.remove('quizmaster_scan_owner');
        else await chrome.storage.local.set({ quizmaster_scan_cooldown: Math.max(data.quizmaster_scan_cooldown || 0, Number(message.until) || 0) });
        respond({ ok: true });
      } else respond({ ok: false, error: 'Phiên quét không còn giữ khóa; đã dừng.' });
    }).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_ai_ask') {
    // Gọi API từ background để không dính CORS của trang; key không đi qua trang web.
    if (!/^https?:\/\/(?:[a-z0-9-]+\.)?learning2ne1\.com\/view\/luyentap\.php/i.test(sender.url || '')) { respond({ ok: false, error: 'Chỉ dùng được ở trang luyện tập.' }); return; }
    chrome.storage.local.get([QuizAI.SETTINGS_KEY, 'quizmaster_deduction']).then(d => {
      const qKey = QuizCore.keyOf(message.question);
      const eliminated = d.quizmaster_deduction?.provenFalse?.[qKey] || [];
      return QuizAI.ask(d[QuizAI.SETTINGS_KEY] || {}, message.question, { eliminated, getImage: bgGetImage });
    })
      .then(draft => respond({ ok: true, draft })).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_record_attempt') {
    queued(() => recordAndSolveAttempt(message.attempt))
      .then(res => { respond({ ok: true, ...res }); scheduleSync(2000); })
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_record_diag') {
    // Cho trang web (qua web-bridge) xem nhật ký ghi lượt của máy này: trang web không đọc được chrome.storage.
    chrome.storage.local.get(['quizmaster_record_log', 'quizmaster_attempts', QuizSync.STATE_KEY]).then(d => {
      const atts = Array.isArray(d.quizmaster_attempts) ? d.quizmaster_attempts : [];
      const newest = atts.reduce((m, a) => (String(a?.recordedAt || '') > m ? String(a.recordedAt) : m), '');
      const st = d[QuizSync.STATE_KEY] || {};
      respond({ ok: true, version: chrome.runtime.getManifest().version, log: d.quizmaster_record_log || [], attempts: atts.length, newestAttemptAt: newest, syncAt: st.last?.at || '', syncError: st.error || '' });
    }).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_run_deduction') {
    queued(() => recomputeDeduction())
      .then(res => {
        if (res?.newlyLocked || res?.newlyUnlocked || res?.newlyFlaggedWrong) scheduleSync(1500);
        respond({ ok: true, ...res });
      })
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_ai_save') {
    // Mọi ghi nháp đáp án đi qua cùng hàng đợi để không ghi đè lẫn nhau.
    bankWrites = bankWrites.then(() => saveDraft(message.key, message.draft))
      .then(draft => { respond({ ok: true, draft }); scheduleSync(); }).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_kho_delete') {
    // Xóa/khôi phục câu: ghi dấu xóa (có drev) qua hàng đợi chung rồi đồng bộ cho cả nhóm.
    queued(async () => {
      const map = (await chrome.storage.local.get(QuizSync.DELETED_KEY))[QuizSync.DELETED_KEY] || {};
      const next = QuizSync.nextDeleted(map, message.keys || [], message.deleted);
      await chrome.storage.local.set({ [QuizSync.DELETED_KEY]: next });
      return next;
    }).then(deleted => { respond({ ok: true, deleted }); scheduleSync(); }).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_adopt') {
    // Trang Kho ghép dữ liệu đóng gói sẵn + bộ nhớ trang; phần nền chỉ thấy chrome.storage. Nhập phần còn thiếu vào đó
    // để đồng bộ nhóm thấy cùng một Kho với trang Kho.
    queued(async () => {
      const d = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank']);
      await chrome.storage.local.set({
        quizmaster_raw_bank: QuizCore.rawBankFrom(d.quizmaster_raw_bank, message.raw || []),
        quizmaster_bank: QuizCore.bankFrom(d.quizmaster_bank, message.bank || [])
      });
    }).then(() => { updateBadge().catch(() => {}); respond({ ok: true }); }).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_sync_now') { runSync(true, message.reset).then(respond); return true; }
  if (message?.type === 'quizmaster_sync_if_stale') {
    syncIfStale(Number(message.maxAgeMs) || 25000)
      .then(respond)
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_totp_publish') {
    chrome.storage.local.get(QuizSync.SETTINGS_KEY)
      .then(d => resolveEffectiveSyncSettings(d[QuizSync.SETTINGS_KEY], { persist: false }))
      .then(cfg => QuizSync.publishInvite(cfg, Date.now(), message.prevCode || '', (u, o) => fetch(u, o)))
      .then(info => respond({ ok: true, info })).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_shared_preset') {
    fetchSharedPreset().then(preset => respond({ ok: !!preset, preset })).catch(() => respond({ ok: false }));
    return true;
  }
  if (message?.type === 'quizmaster_ensure_preset') {
    ensurePreset().then(preset => respond({ ok: true, preset })).catch(() => respond({ ok: false }));
    return true;
  }
  if (message?.type === 'quizmaster_totp_redeem') {
    chrome.storage.local.get(QuizSync.SETTINGS_KEY)
      .then(d => resolveEffectiveSyncSettings(d[QuizSync.SETTINGS_KEY], { persist: false }))
      .then(cfg => QuizSync.redeemInvite(cfg, message.code, Date.now(), (u, o) => fetch(u, o)))
      .then(res => respond({ ok: true, ...res })).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_sync_check') {
    chrome.storage.local.get(QuizSync.SETTINGS_KEY)
      .then(d => resolveEffectiveSyncSettings(d[QuizSync.SETTINGS_KEY], { persist: false }))
      .then(cfg => QuizSync.check({ ...cfg, enabled: true }, (u, o) => fetch(u, o)))
      .then(() => respond({ ok: true })).catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_fetch_image') {
    handleFetchImage(message)
      .then(res => respond(res))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_audit_history') {
    (message.key
      ? QuizDB.getHistory(message.key, Number(message.limit) || 20)
      : QuizDB.getRecentAudits(Number(message.limit) || 50))
      .then(history => respond({ ok: true, history }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_audit_rollback') {
    queued(() => rollbackAuditDraft(message))
      .then(draft => { respond({ ok: true, draft }); scheduleSync(); })
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_snapshot_save') {
    queued(() => saveBackupSnapshot(message))
      .then(snapshot => respond({ ok: true, snapshot }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_snapshot_list') {
    QuizDB.listSnapshots()
      .then(snapshots => respond({ ok: true, snapshots }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_snapshot_restore') {
    queued(() => restoreBackupSnapshot(message))
      .then(res => { if (!message.dryRun) { updateBadge().catch(() => {}); scheduleSync(); } respond({ ok: true, ...res }); })
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_snapshot_delete') {
    QuizDB.deleteSnapshot(message.id)
      .then(deleted => respond({ ok: true, deleted }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_health_check') {
    runHealthCheck()
      .then(res => respond({ ok: true, ...res }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_open_sidepanel') {
    openSidePanelOrTab({ tab: sender?.tab, windowId: message.windowId, hash: message.hash || '' })
      .then(res => respond(res))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_notify') {
    sendNotification(message)
      .then(res => respond(res))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_notes_save') {
    (typeof QuizDB !== 'undefined'
      ? QuizDB.saveNote(message.key, message.note || message)
      : Promise.reject(new Error('QuizDB chưa sẵn sàng.')))
      .then(note => respond({ ok: true, note }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_notes_get_all') {
    (typeof QuizDB !== 'undefined'
      ? QuizDB.getAllNotes()
      : Promise.resolve({}))
      .then(notes => respond({ ok: true, notes }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_telemetry') {
    runTelemetry()
      .then(res => respond({ ok: true, ...res }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_qr_svg') {
    try {
      if (typeof QuizQR === 'undefined' || typeof QuizQR.renderSvg !== 'function') {
        throw new Error('QuizQR chưa sẵn sàng.');
      }
      const svg = QuizQR.renderSvg(message.text, message.opts || {});
      respond({ ok: true, svg });
    } catch (error) {
      respond({ ok: false, error: String(error.message || error) });
    }
    return true;
  }
  if (typeof message?.type === 'string' && message.type.startsWith('quizmaster_runner_')) {
    handleRunnerMessage(message, sender)
      .then(res => respond(res))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_pending_save') {
    queued(() => savePendingAttemptEntry(message.snap, sender?.tab?.id ?? null))
      .then(res => respond({ ok: true, ...res }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_pending_resolve') {
    queued(() => resolvePendingAttemptEntry(message.query || {}, sender?.tab?.id ?? null))
      .then(entry => respond({ ok: true, entry }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'quizmaster_pending_mark_recorded') {
    queued(() => markPendingAttemptEntryRecorded(message.snap))
      .then(() => respond({ ok: true }))
      .catch(error => respond({ ok: false, error: String(error.message || error) }));
    return true;
  }
  if (!['quizmaster_merge', 'quizmaster_merge_raw'].includes(message?.type)) return;
  bankWrites = bankWrites.then(async () => {
    const raw = message.type === 'quizmaster_merge_raw';
    const key = raw ? 'quizmaster_raw_bank' : 'quizmaster_bank';
    const stored = await chrome.storage.local.get(key);
    const before = Object.keys(stored[key] || {}).length;
    const bank = raw ? QuizCore.rawBankFrom(stored[key], message.items) : QuizCore.bankFrom(stored[key], message.items);
    await chrome.storage.local.set({ [key]: bank });
    respond({ ok: true, bank, added: Object.keys(bank).length - before });
    updateBadge().catch(() => {});
    if (raw) { precacheQuestionImages(message.items); autoAnswer(message.items); scheduleSync(); }
  }).catch(error => { respond({ ok: false, error: String(error.message || error) }); });
  return true;
});
// Phím tắt cấp activeTab cho tab hiện tại; captureVisibleTab không chạy được từ nút trong trang.
chrome.commands?.onCommand.addListener(async (command, tab) => {
  if (command === 'open-sidepanel') {
    await openSidePanelOrTab({ tab }).catch(() => {});
    return;
  }
  if (command !== 'capture-page' || !/^https?:\/\/(?:[a-z0-9-]+\.)?learning2ne1\.com\//i.test(tab?.url || '')) return;
  const say = message => chrome.tabs.sendMessage(tab.id, message).catch(() => {});
  try {
    await say({ type: 'quizmaster_shot_prepare' });
    await new Promise(r => setTimeout(r, 200));
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    await say({ type: 'quizmaster_shot_done', dataUrl });
  } catch (error) { await say({ type: 'quizmaster_shot_done', error: String(error.message || error) }); }
});
// Mỗi lần người dùng/AI ghi đáp án, rev tăng 1 và ghi nhật ký kiểm toán vào QuizDB; xóa = đánh dấu deleted.
async function saveDraft(key, draft, auditMeta = {}) {
  const data = await chrome.storage.local.get(QuizAI.ANSWERS_KEY);
  const answers = data[QuizAI.ANSWERS_KEY] || {};
  const prev = answers[key] ? JSON.parse(JSON.stringify(answers[key])) : null;
  let safeDraft = draft;
  if (safeDraft && safeDraft.verify?.verdict === 'proven_wrong' && (safeDraft.locked || safeDraft.provenBy === 'math' || safeDraft.proofReason)) {
    safeDraft = { ...safeDraft, locked: false };
    delete safeDraft.provenBy;
    delete safeDraft.proofReason;
    delete safeDraft.lockedAt;
  }
  const next = QuizSync.nextDraft(answers[key], safeDraft);
  answers[key] = next;
  await chrome.storage.local.set({ [QuizAI.ANSWERS_KEY]: answers });
  if (typeof QuizDB !== 'undefined' && typeof QuizDB.recordAudit === 'function') {
    try {
      await QuizDB.recordAudit(key, {
        prev,
        next,
        by: auditMeta.by || next?.by || prev?.by || 'user',
        model: auditMeta.model || next?.model || prev?.model || '',
        action: auditMeta.action || undefined,
        at: next?.at || new Date().toISOString(),
        rev: next?.rev || 0,
        note: auditMeta.note || ''
      });
    } catch (error) {
      console.warn('[QuizMaster] audit:', error?.message || error);
    }
  }
  return next;
}

// ---------- (#21, #24, #30) Image Cache, Audit Rollback, Rolling Snapshots & Health ----------
const SNAPSHOT_STORAGE_KEYS = [
  'quizmaster_bank',
  'quizmaster_raw_bank',
  typeof QuizAI !== 'undefined' ? QuizAI.ANSWERS_KEY : 'quizmaster_ai_answers',
  typeof QuizSync !== 'undefined' ? QuizSync.DELETED_KEY : 'quizmaster_deleted',
  'quizmaster_bits',
  'quizmaster_docs',
  'quizmaster_attempts',
  'quizmaster_deduction',
  'quizmaster_meta'
];

// ---------- (v3.0.0) Side Panel, Context Menus, Notifications, Badge & Telemetry ----------
async function openSidePanelOrTab({ tab = null, windowId = null, hash = '' } = {}) {
  const cleanHash = hash ? (String(hash).startsWith('#') ? String(hash) : '#' + String(hash)) : '';
  let activeTab = tab;
  if (!activeTab && !windowId && chrome.tabs?.query) {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = Array.isArray(tabs) ? tabs[0] : null;
    } catch {}
  }
  const targetTabId = activeTab?.id;
  const targetWindowId = windowId || activeTab?.windowId;

  if (chrome.sidePanel?.open) {
    try {
      if (cleanHash && typeof chrome.sidePanel.setOptions === 'function') {
        await chrome.sidePanel.setOptions({
          ...(targetTabId ? { tabId: targetTabId } : {}),
          path: 'practice.html' + cleanHash,
          enabled: true
        });
      }
      if (targetTabId) {
        await chrome.sidePanel.open({ tabId: targetTabId });
        return { ok: true, mode: 'sidepanel', tabId: targetTabId, hash: cleanHash };
      }
      if (targetWindowId) {
        await chrome.sidePanel.open({ windowId: targetWindowId });
        return { ok: true, mode: 'sidepanel', windowId: targetWindowId, hash: cleanHash };
      }
    } catch {}
  }

  if (chrome.tabs?.create) {
    const baseUrl = chrome.runtime?.getURL ? chrome.runtime.getURL('practice.html') : 'practice.html';
    await chrome.tabs.create({ url: baseUrl + cleanHash });
    return { ok: true, mode: 'tab', hash: cleanHash };
  }
  return { ok: false, error: 'Không mở được Side Panel hoặc tab mới.' };
}

function ensureContextMenus() {
  if (!chrome.contextMenus?.create) return;
  try {
    const createLookup = () => {
      try {
        chrome.contextMenus.create({
          id: 'quizmaster-lookup',
          title: 'Tra cứu trong QuizMaster',
          contexts: ['selection']
        }, () => { void chrome.runtime?.lastError; });
      } catch {}
    };
    if (typeof chrome.contextMenus.removeAll === 'function') {
      chrome.contextMenus.removeAll(createLookup);
    } else {
      createLookup();
    }
  } catch {}
}

chrome.runtime?.onInstalled?.addListener(() => {
  ensureContextMenus();
  if (typeof QuizDB !== 'undefined' && typeof QuizDB.migrate === 'function') {
    QuizDB.migrate().catch(() => {});
  }
  updateBadge().catch(() => {});
  queued(() => recomputeDeduction())
    .then(res => { if (res?.newlyUnlocked || res?.newlyFlaggedWrong || res?.newlyLocked) scheduleSync(1500); })
    .catch(() => {});
  syncIfStale(0).catch(() => {});
});
chrome.runtime?.onStartup?.addListener(() => {
  syncIfStale(0).catch(() => {});
});

chrome.contextMenus?.onClicked?.addListener((info, tab) => {
  if (info?.menuItemId !== 'quizmaster-lookup') return;
  const sel = String(info.selectionText || '').trim().slice(0, 200);
  const hash = sel ? `#lookup=${encodeURIComponent(sel)}` : '';
  openSidePanelOrTab({ tab, hash }).catch(() => {});
});

async function sendNotification(opts = {}) {
  if (!chrome.notifications?.create) {
    return { ok: false, skipped: true, reason: 'notifications_unavailable' };
  }
  const title = String(opts.title || 'QuizMaster').trim();
  const message = String(opts.message || '').trim();
  if (!message) throw new Error('Thiếu nội dung thông báo.');
  const id = String(opts.id || `qm-${Date.now()}`);
  const iconUrl = chrome.runtime?.getURL ? chrome.runtime.getURL('icons/icon128.png') : 'icons/icon128.png';
  await new Promise((resolve, reject) => {
    try {
      const maybe = chrome.notifications.create(id, {
        type: 'basic',
        iconUrl,
        title,
        message,
        priority: Number(opts.priority || 1)
      }, createdId => {
        if (chrome.runtime?.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(createdId || id);
      });
      if (maybe && typeof maybe.then === 'function') maybe.then(resolve, reject);
    } catch (err) {
      reject(err);
    }
  });
  return { ok: true, id };
}

async function updateBadge() {
  if (!chrome.action?.setBadgeText) return { ok: false, skipped: true };
  const d = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank', 'quizmaster_lockout_log']);
  let total = 0;
  if (typeof QuizCore !== 'undefined' && typeof QuizCore.splitBanks === 'function') {
    total = QuizCore.splitBanks(d.quizmaster_bank || {}, d.quizmaster_raw_bank || {}).all.length;
  } else {
    total = Math.max(Object.keys(d.quizmaster_raw_bank || {}).length, Object.keys(d.quizmaster_bank || {}).length);
  }
  let highAlert = false;
  const log = d.quizmaster_lockout_log;
  const cutoff = Date.now() - 12 * 60 * 60 * 1000;
  if (log && typeof log === 'object') {
    const buckets = Array.isArray(log) ? [log] : Object.values(log);
    for (const entries of buckets) {
      if (!Array.isArray(entries)) continue;
      const recent = entries
        .map(e => ({ e, ts: Number.isFinite(Number(e?.ts)) ? Number(e.ts) : (typeof e?.at === 'number' ? e.at : (Date.parse(e?.at || '') || 0)) }))
        .filter(x => x.ts >= cutoff)
        .sort((a, b) => a.ts - b.ts);
      let streak = 0;
      for (let i = recent.length - 1; i >= 0; i--) {
        const e = recent[i].e;
        const pct = Number(e?.scorePct ?? e?.pct);
        const failed = Number.isFinite(pct) ? pct < 20 : e?.passed === false;
        if (failed) streak++;
        else break;
      }
      if (streak >= 2) { highAlert = true; break; }
    }
  }
  const text = highAlert ? '!' : (total > 0 ? (total > 999 ? '999+' : String(total)) : '');
  const color = highAlert ? '#dc2626' : '#18181b';
  try { await chrome.action.setBadgeText({ text }); } catch {}
  try {
    if (chrome.action.setBadgeBackgroundColor) {
      await chrome.action.setBadgeBackgroundColor({ color });
    }
  } catch {}
  return { ok: true, text, total, highAlert };
}

async function runTelemetry() {
  const answersKey = typeof QuizAI !== 'undefined' ? QuizAI.ANSWERS_KEY : 'quizmaster_ai_answers';
  const [telemetry, d] = await Promise.all([
    typeof QuizDB !== 'undefined' && typeof QuizDB.getTelemetry === 'function' ? QuizDB.getTelemetry() : Promise.resolve(null),
    chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank', answersKey])
  ]);
  let bytesInUse = null;
  if (typeof chrome.storage?.local?.getBytesInUse === 'function') {
    try { bytesInUse = await chrome.storage.local.getBytesInUse(null); } catch {}
  }
  return {
    telemetry,
    storage: {
      bytesInUse,
      rawCount: Object.keys(d.quizmaster_raw_bank || {}).length,
      bankCount: Object.keys(d.quizmaster_bank || {}).length,
      answerCount: Object.keys(d[answersKey] || {}).length
    }
  };
}

async function bgGetImage(url) {
  if (!url || typeof QuizDB === 'undefined') return null;
  try {
    const cached = await QuizDB.getImage(url);
    if (cached?.dataUrl) return cached.dataUrl;
    if (/^https?:\/\//i.test(url)) {
      const fetched = await QuizDB.fetchAndCacheImage(url, (u, o) => fetch(u, { credentials: 'include', ...(o || {}) }));
      return fetched?.dataUrl || null;
    }
  } catch {}
  return null;
}

async function handleFetchImage(message) {
  const url = String(message?.url || '').trim();
  if (!url || (!/^https?:\/\//i.test(url) && !/^data:image\//i.test(url))) {
    throw new Error('URL ảnh không hợp lệ.');
  }
  if (message?.dataUrl && /^data:image\//i.test(String(message.dataUrl))) {
    const saved = await QuizDB.cacheImage(url, String(message.dataUrl), message.meta || {});
    return { ok: true, dataUrl: saved.dataUrl, cached: true, fromCache: false, hash: saved.hash, mimeType: saved.mimeType, bytes: saved.bytes };
  }
  const rec = await QuizDB.fetchAndCacheImage(
    url,
    (u, o) => fetch(u, { credentials: 'include', ...(o || {}) }),
    { force: !!message?.force, meta: message?.meta || {} }
  );
  return { ok: true, dataUrl: rec.dataUrl, cached: true, fromCache: !!rec.fromCache, hash: rec.hash, mimeType: rec.mimeType, bytes: rec.bytes };
}

function precacheQuestionImages(items) {
  if (!Array.isArray(items) || !items.length || typeof QuizDB === 'undefined') return;
  const urls = new Set();
  for (const q of items) {
    if (!q || typeof q !== 'object') continue;
    if (typeof q.imageUrl === 'string' && /^https?:\/\//i.test(q.imageUrl)) urls.add(q.imageUrl);
    if (Array.isArray(q.images)) {
      for (const u of q.images) {
        if (typeof u === 'string' && /^https?:\/\//i.test(u)) urls.add(u);
      }
    }
  }
  if (!urls.size) return;
  Promise.resolve().then(async () => {
    for (const url of urls) {
      try {
        if (await QuizDB.hasImage(url)) continue;
        await QuizDB.fetchAndCacheImage(url, (u, o) => fetch(u, { credentials: 'include', ...(o || {}) }));
      } catch {}
    }
  }).catch(() => {});
}

async function rollbackAuditDraft(message) {
  const key = String(message?.key || '').trim();
  if (!key) throw new Error('Thiếu khóa câu hỏi để khôi phục đáp án.');
  let targetDraft;
  let rollbackNote = String(message?.note || '');
  if (message.draft !== undefined) {
    targetDraft = message.draft;
  } else {
    const history = await QuizDB.getHistory(key, 100);
    if (!history.length) throw new Error('Chưa có lịch sử thay đổi cho câu hỏi này.');
    let entry = null;
    if (message.auditId) {
      entry = history.find(h => h.id === message.auditId);
      if (!entry) throw new Error('Không tìm thấy bản ghi lịch sử cần khôi phục.');
      targetDraft = message.usePrev ? entry.prev : (entry.next !== undefined ? entry.next : entry.prev);
      rollbackNote = rollbackNote || `Khôi phục từ mục ${entry.id} (rev ${entry.rev})`;
    } else if (typeof message.rev === 'number') {
      entry = history.find(h => h.rev === message.rev);
      if (!entry) throw new Error(`Không tìm thấy phiên bản rev ${message.rev}.`);
      targetDraft = message.usePrev ? entry.prev : entry.next;
      rollbackNote = rollbackNote || `Khôi phục phiên bản rev ${entry.rev}`;
    } else {
      entry = history[0];
      targetDraft = entry.prev;
      rollbackNote = rollbackNote || `Hoàn tác thay đổi rev ${entry.rev}`;
    }
  }
  if (!targetDraft || targetDraft.deleted) {
    return saveDraft(key, null, { action: 'rollback', by: 'user', note: rollbackNote || 'Khôi phục trạng thái trống' });
  }
  const restored = { ...targetDraft, at: new Date().toISOString() };
  delete restored.deleted;
  delete restored.rev;
  return saveDraft(key, restored, { action: 'rollback', by: 'user', model: restored.model || '', note: rollbackNote || 'Khôi phục từ lịch sử' });
}

async function saveBackupSnapshot(message) {
  let payload = message?.payload;
  if (!payload || typeof payload !== 'object') {
    const data = await chrome.storage.local.get(SNAPSHOT_STORAGE_KEYS);
    const fsrsCards = typeof QuizDB.getAllStudyCards === 'function' ? await QuizDB.getAllStudyCards() : {};
    const notes = typeof QuizDB.getAllNotes === 'function' ? await QuizDB.getAllNotes() : {};
    payload = { ...data, fsrsCards, notes };
  }
  return QuizDB.saveSnapshot(message?.label || '', payload, { meta: message?.meta || {} });
}

async function restoreBackupSnapshot(message) {
  const snap = await QuizDB.restoreSnapshot(message?.id);
  if (!message?.dryRun && snap.payload && typeof snap.payload === 'object') {
    const p = snap.payload;
    const toWrite = {};
    const aliases = {
      quizmaster_bank: p.quizmaster_bank ?? p.bank,
      quizmaster_raw_bank: p.quizmaster_raw_bank ?? p.raw,
      [QuizAI.ANSWERS_KEY]: p[QuizAI.ANSWERS_KEY] ?? p.answers,
      [QuizSync.DELETED_KEY]: p[QuizSync.DELETED_KEY] ?? p.deleted,
      quizmaster_bits: p.quizmaster_bits ?? p.bits,
      quizmaster_docs: p.quizmaster_docs ?? p.docs,
      quizmaster_attempts: p.quizmaster_attempts ?? p.attempts,
      quizmaster_deduction: p.quizmaster_deduction ?? p.deduction,
      quizmaster_meta: p.quizmaster_meta ?? p.meta
    };
    for (const [k, v] of Object.entries(aliases)) {
      if (v !== undefined) toWrite[k] = v;
    }
    if (Object.keys(toWrite).length) {
      await chrome.storage.local.set(toWrite);
    }
    if (p.fsrsCards && typeof p.fsrsCards === 'object' && typeof QuizDB.clearStudyCards === 'function') {
      await QuizDB.clearStudyCards();
      for (const [k, card] of Object.entries(p.fsrsCards)) {
        if (card && typeof card === 'object') await QuizDB.saveStudyCard(k, card);
      }
    }
    if (p.notes && typeof p.notes === 'object' && typeof QuizDB.saveNote === 'function') {
      for (const [k, note] of Object.entries(p.notes)) {
        if (note && typeof note === 'object') await QuizDB.saveNote(k, note);
      }
    }
  }
  return {
    snapshot: {
      id: snap.id,
      label: snap.label,
      createdAt: snap.createdAt,
      checksum: snap.checksum,
      sizeBytes: snap.sizeBytes,
      meta: snap.meta,
      verified: snap.verified
    },
    payload: snap.payload
  };
}

async function runHealthCheck() {
  const d = await chrome.storage.local.get([QuizSync.SETTINGS_KEY, 'quizmaster_raw_bank', 'quizmaster_bank', QuizAI.ANSWERS_KEY]);
  const settings = await resolveEffectiveSyncSettings(d[QuizSync.SETTINGS_KEY], { persist: false });
  const [sync, images, dbStats] = await Promise.all([
    QuizSync.healthCheck(settings, syncStore, (u, o) => fetch(u, o)),
    QuizDB.listImageStats(),
    QuizDB.stats()
  ]);
  let bytesInUse = null;
  if (typeof chrome.storage?.local?.getBytesInUse === 'function') {
    try { bytesInUse = await chrome.storage.local.getBytesInUse(null); } catch {}
  }
  return {
    sync,
    healthy: sync.ok,
    latencyMs: sync.latencyMs,
    supabaseReachable: sync.supabaseReachable,
    tableCount: sync.tableCount,
    lastSyncAt: sync.lastSyncAt,
    outboxPending: sync.outboxPending,
    warnings: sync.warnings,
    images,
    storage: {
      bytesInUse,
      rawCount: Object.keys(d.quizmaster_raw_bank || {}).length,
      bankCount: Object.keys(d.quizmaster_bank || {}).length,
      answerCount: Object.keys(d[QuizAI.ANSWERS_KEY] || {}).length,
      snapshotCount: dbStats.snapshotCount,
      auditCount: dbStats.auditCount,
      fsrsCount: dbStats.fsrsCount,
      dbBackend: dbStats.backend
    }
  };
}

// Câu mới quét được hỏi Claude lần lượt (không song song) khi bật "Tự trả lời".
let aiQueue = Promise.resolve();
function autoAnswer(items) {
  aiQueue = aiQueue.then(async () => {
    const data = await chrome.storage.local.get([QuizAI.SETTINGS_KEY, QuizAI.ANSWERS_KEY]);
    const settings = data[QuizAI.SETTINGS_KEY];
    if (!settings?.autoAnswer || !QuizAI.hasKey(settings)) return;
    const answered = data[QuizAI.ANSWERS_KEY] || {};
    for (const q of items) {
      const key = QuizCore.keyOf(q);
      if ((answered[key] && !answered[key].deleted) || !QuizAI.answerable(q)) continue;
      await new Promise(r => setTimeout(r, QuizAI.PACE_MS));
      try {
        const draft = await QuizAI.ask(settings, q, { getImage: bgGetImage });
        const write = bankWrites.then(() => saveDraft(key, draft));
        bankWrites = write.catch(() => {});
        await write;
        answered[key] = draft;
        scheduleSync();
      } catch (error) { console.warn('[QuizMaster] AI:', error.message); if (QuizAI.isFatal(error.message)) return; }
    }
  }).catch(() => {});
}
function clearScanOwner(tabId) {
  bankWrites = bankWrites.then(async () => {
    const data = await chrome.storage.local.get('quizmaster_scan_owner');
    if (data.quizmaster_scan_owner?.tabId === tabId) await chrome.storage.local.remove('quizmaster_scan_owner');
  }).catch(() => {});
}
chrome.tabs?.onRemoved?.addListener(tabId => {
  clearScanOwner(tabId);
  handleRunnerTabRemoved(tabId);
});
chrome.tabs?.onUpdated?.addListener((tabId, change) => { if (change.status === 'loading') clearScanOwner(tabId); });

// ---------- (v3.4.0) 3-Topic Practice Runner Orchestrator & Concurrent Pending Attempts ----------
let runnerQueue = Promise.resolve();
const runnerQueued = fn => {
  const p = runnerQueue.then(fn);
  runnerQueue = p.catch(() => {});
  return p;
};
const runnerAdvanceTimers = new Map();
const runnerSubmitTimers = new Map();

function clearRunnerAdvanceTimer(bitId) {
  const key = String(bitId || '');
  const timer = runnerAdvanceTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    runnerAdvanceTimers.delete(key);
  }
}

function clearRunnerSubmitTimer(bitId) {
  const key = String(bitId || '');
  const timer = runnerSubmitTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    runnerSubmitTimers.delete(key);
  }
}

function clearAllRunnerAdvanceTimers() {
  for (const timer of runnerAdvanceTimers.values()) clearTimeout(timer);
  runnerAdvanceTimers.clear();
  for (const timer of runnerSubmitTimers.values()) clearTimeout(timer);
  runnerSubmitTimers.clear();
}

async function savePendingAttemptEntry(snap, tabId = null) {
  if (!snap || typeof QuizRunner === 'undefined') return { saved: false };
  const stored = await chrome.storage.local.get([QuizRunner.PENDING_MAP_KEY]);
  const nextMap = QuizRunner.upsertPendingAttempt(stored[QuizRunner.PENDING_MAP_KEY], snap, tabId, Date.now());
  await chrome.storage.local.set({
    [QuizRunner.PENDING_MAP_KEY]: nextMap,
    quizmaster_pending_attempt: { ...snap, ...(Number.isInteger(tabId) ? { tabId } : {}) }
  });
  return { saved: true };
}

async function resolvePendingAttemptEntry(query = {}, tabId = null) {
  if (typeof QuizRunner === 'undefined') return null;
  const stored = await chrome.storage.local.get([QuizRunner.PENDING_MAP_KEY, 'quizmaster_pending_attempt']);
  const hit = QuizRunner.resolvePendingAttempt(stored[QuizRunner.PENDING_MAP_KEY], {
    ...query,
    tabId: Number.isInteger(tabId) ? tabId : query.tabId
  }, Date.now());
  if (hit) return hit;
  const legacy = stored.quizmaster_pending_attempt;
  if (legacy && QuizRunner.isFreshPending(legacy, Date.now())) {
    if (!query.topicKey || !legacy.topicKey || legacy.topicKey === query.topicKey) return legacy;
  }
  return null;
}

async function markPendingAttemptEntryRecorded(snap) {
  if (!snap || typeof QuizRunner === 'undefined') return;
  const stored = await chrome.storage.local.get([QuizRunner.PENDING_MAP_KEY, 'quizmaster_pending_attempt']);
  const nextMap = QuizRunner.markPendingAttemptRecorded(stored[QuizRunner.PENDING_MAP_KEY], snap, Date.now());
  const patch = { [QuizRunner.PENDING_MAP_KEY]: nextMap };
  const legacy = stored.quizmaster_pending_attempt;
  if (legacy && ((snap.id && legacy.id === snap.id) || (snap.attemptId && legacy.attemptId === snap.attemptId))) {
    patch.quizmaster_pending_attempt = { ...legacy, recorded: true };
  }
  await chrome.storage.local.set(patch);
}

async function readRunnerState() {
  const stored = await chrome.storage.local.get(QuizRunner.STORAGE_KEY);
  return QuizRunner.normalizeState(stored[QuizRunner.STORAGE_KEY]);
}

async function writeRunnerState(state) {
  const normalized = QuizRunner.normalizeState(state);
  normalized.updatedAt = new Date().toISOString();
  await chrome.storage.local.set({ [QuizRunner.STORAGE_KEY]: normalized });
  return normalized;
}

function computeLockoutForTopicKey(log, topicKey, nowMs = Date.now()) {
  const list = Array.isArray(log?.[topicKey]) ? log[topicKey] : [];
  const windowStart = nowMs - 12 * 60 * 60 * 1000;
  const recent = list
    .filter(item => item && Number(item.ts) > windowStart && Number(item.ts) <= nowMs + 60000)
    .sort((a, b) => a.ts - b.ts);
  const isFail = item => {
    const pct = Number(item?.scorePct ?? item?.pct);
    return Number.isFinite(pct) ? pct < 20 : item?.passed === false;
  };
  const fails = [];
  for (let i = recent.length - 1; i >= 0; i--) {
    if (isFail(recent[i])) fails.unshift(recent[i]);
    else break;
  }
  const oldestFailTs = fails.length ? Number(fails[0].ts) : null;
  const expiresAt = oldestFailTs ? oldestFailTs + 12 * 60 * 60 * 1000 : null;
  return {
    topicKey,
    failCount: fails.length,
    passCount: recent.filter(item => !isFail(item)).length,
    remainingBudget: Math.max(0, 3 - fails.length),
    maxFails: 3,
    expiresAt,
    expiresInMs: expiresAt ? Math.max(0, expiresAt - nowMs) : 0,
    level: fails.length >= 2 ? 'danger' : fails.length >= 1 ? 'warn' : 'ok'
  };
}

async function readLockoutStatusesForState(state) {
  const stored = await chrome.storage.local.get('quizmaster_lockout_log');
  const log = stored.quizmaster_lockout_log && typeof stored.quizmaster_lockout_log === 'object' ? stored.quizmaster_lockout_log : {};
  const out = {};
  const nowMs = Date.now();
  for (const [bitId, topic] of Object.entries(state.topics || {})) {
    const tk = QuizRunner.topicKeyFor(bitId, state.host);
    out[bitId] = computeLockoutForTopicKey(log, tk, nowMs);
  }
  return out;
}

async function readTopicCoverageForState(state) {
  const d = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank', QuizAI.ANSWERS_KEY, QuizSync.DELETED_KEY]);
  const split = QuizCore.splitBanks(d.quizmaster_bank || {}, d.quizmaster_raw_bank || {});
  const answers = d[QuizAI.ANSWERS_KEY] || {};
  const deleted = d[QuizSync.DELETED_KEY] || {};
  const out = {};
  for (const bitId of Object.keys(state.topics || {})) {
    out[bitId] = QuizRunner.computeTopicCoverage(split.all, answers, bitId, deleted, QuizCore.keyOf);
  }
  return out;
}

async function isTabAlive(tabId) {
  if (!Number.isInteger(tabId) || !chrome.tabs?.get) return null;
  try { return await chrome.tabs.get(tabId); } catch { return null; }
}

async function findTopicTabByUrl(state, bitId, claimedTabIds = new Set()) {
  if (!chrome.tabs?.query) return null;
  try {
    const tabs = await chrome.tabs.query({ url: `*://${state.host}/view/*` });
    for (const tab of (Array.isArray(tabs) ? tabs : [])) {
      if (!tab?.id || claimedTabIds.has(tab.id)) continue;
      const info = QuizRunner.parseUrlInfo(tab.url || '');
      if (info.bitId === String(bitId)) return tab;
    }
  } catch {}
  return null;
}

async function openOrReuseTopicTab(state, bitId, opts = {}) {
  const topic = state.topics[String(bitId)];
  if (!topic) throw new Error(`Không tìm thấy chủ đề #${bitId}.`);
  const targetUrl = QuizRunner.topicPracticeUrl(topic, state.host);
  const claimed = new Set(
    Object.values(state.topics)
      .filter(t => t.bitId !== topic.bitId && Number.isInteger(t.tabId))
      .map(t => t.tabId)
  );
  let tab = await isTabAlive(topic.tabId);
  if (!tab) tab = await findTopicTabByUrl(state, bitId, claimed);

  const nowIso = new Date().toISOString();
  if (tab) {
    topic.tabId = tab.id;
    topic.windowId = Number.isInteger(tab.windowId) ? tab.windowId : topic.windowId;
    const info = QuizRunner.parseUrlInfo(tab.url || '');
    const alreadyOnThisPractice = info.pageKind === 'practice' && info.bitId === topic.bitId && info.host === state.host;
    if (opts.forceNavigate || !alreadyOnThisPractice) {
      topic.phase = 'opening';
      topic.statusText = 'Đang mở đề luyện tập...';
      topic.nextAdvanceAt = 0;
      topic.lastUpdatedAt = nowIso;
      topic.logs = QuizRunner.appendTopicLog(topic.logs, `Mở trang luyện tập #${topic.bitId}`, 'info');
      await chrome.tabs.update(tab.id, { url: targetUrl, active: !!opts.activate });
    } else {
      if (opts.activate) {
        await chrome.tabs.update(tab.id, { active: true });
        if (Number.isInteger(tab.windowId) && chrome.windows?.update) {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
      }
      if (opts.triggerFill) {
        const useProbe = state.probeMode === true;
        const loMap = useProbe ? await readLockoutStatusesForState(state) : {};
        topic.phase = 'filling';
        topic.statusText = useProbe ? 'Đang chạy Dò đáp án hệ thống (2 neo 20% + 1 thử)...' : 'Đang chạy Điền cả bài theo Kho...';
        topic.lastUpdatedAt = nowIso;
        topic.logs = QuizRunner.appendTopicLog(topic.logs, useProbe ? 'Gửi lệnh Dò đáp án hệ thống (2 neo + 1 thử)' : 'Gửi lệnh Điền cả bài theo Kho', 'info');
        let sent = false;
        try {
          const r = await chrome.tabs.sendMessage(tab.id, { type: 'quizmaster_runner_cmd', action: 'fill_all', bitId: topic.bitId, probeMode: useProbe, focusKey: topic.targetQuestionKey || '', lockoutFailCount: Number(loMap[topic.bitId]?.failCount) || 0 });
          sent = !!r?.ok;
        } catch {}
        if (!sent) {
          topic.phase = 'opening';
          topic.statusText = 'Đang tải lại tab để gắn kết nối tự động...';
          topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Tab cũ mất kết nối script - tự tải lại trang để điền', 'warn');
          await chrome.tabs.update(tab.id, { url: targetUrl, active: !!opts.activate });
        }
      }
    }
    return tab;
  }

  if (!chrome.tabs?.create) throw new Error('Trình duyệt không hỗ trợ tạo tab.');
  topic.phase = 'opening';
  topic.statusText = 'Đang mở tab mới cho chủ đề...';
  topic.nextAdvanceAt = 0;
  topic.lastUpdatedAt = nowIso;
  topic.logs = QuizRunner.appendTopicLog(topic.logs, `Tạo tab mới cho chủ đề #${topic.bitId}`, 'info');
  const createOpts = { url: targetUrl, active: !!opts.activate };
  if (Number.isInteger(opts.windowId)) createOpts.windowId = opts.windowId;
  const created = await chrome.tabs.create(createOpts);
  topic.tabId = created?.id ?? null;
  topic.windowId = Number.isInteger(created?.windowId) ? created.windowId : (Number.isInteger(opts.windowId) ? opts.windowId : null);
  topic.url = targetUrl;
  return created;
}

function findTopicByTabOrBit(state, tabId, bitId) {
  if (Number.isInteger(tabId)) {
    const byTab = Object.values(state.topics).find(t => t.tabId === tabId);
    if (byTab) return byTab;
  }
  if (bitId && state.topics[String(bitId)]) return state.topics[String(bitId)];
  return null;
}

function scheduleRunnerSubmit(bitId, delaySec = 3, extraStaggerMs = 0) {
  const key = String(bitId || '');
  clearRunnerSubmitTimer(key);
  const waitMs = Math.max(1500, Math.min(35000, Math.round((Number(delaySec) || 3) * 1000) + Math.max(0, Number(extraStaggerMs) || 0)));
  const timer = setTimeout(() => {
    runnerSubmitTimers.delete(key);
    runnerQueued(async () => {
      const state = await readRunnerState();
      const topic = state.topics[key];
      if (!state.active || !state.autoSubmit || !topic || !topic.enabled || topic.paused) return;
      if (topic.phase !== 'submitting' && topic.phase !== 'ready_review') return;
      const tab = await isTabAlive(topic.tabId);
      if (!tab) return;
      topic.nextSubmitAt = 0;
      topic.statusText = 'Đang tự bấm Nộp bài...';
      topic.lastUpdatedAt = new Date().toISOString();
      topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Gửi lệnh tự động bấm Nộp bài', 'info');
      await writeRunnerState(state);

      try {
        const res = await chrome.tabs.sendMessage(tab.id, {
          type: 'quizmaster_runner_cmd',
          action: 'submit_practice',
          bitId: key
        });
        if (!res?.ok) {
          const st2 = await readRunnerState();
          const t2 = st2.topics[key];
          if (t2) {
            t2.phase = 'ready_review';
            t2.statusText = `Không tự nộp được (${res?.error || 'chưa thấy nút Nộp bài'}) - chờ bạn bấm thủ công`;
            t2.logs = QuizRunner.appendTopicLog(t2.logs, t2.statusText, 'warn');
            await writeRunnerState(st2);
          }
        } else {
          // Watchdog 9s: nếu trang vẫn chưa chuyển sang trang điểm, tự gỡ kẹt thay vì đứng mãi ở "Đang tự bấm Nộp bài..."
          const submitStamp = topic.lastUpdatedAt;
          setTimeout(() => {
            runnerQueued(async () => {
              const stWatch = await readRunnerState();
              const tWatch = stWatch.topics[key];
              if (!tWatch || tWatch.phase !== 'submitting' || tWatch.lastUpdatedAt !== submitStamp) return;
              tWatch.phase = 'ready_review';
              tWatch.nextSubmitAt = 0;
              tWatch.statusText = 'Trang chưa chuyển sau khi bấm Nộp bài - hãy kiểm tra hoặc bấm Mở tab để Nộp bài';
              tWatch.logs = QuizRunner.appendTopicLog(tWatch.logs, 'Quá 9s chưa thấy chuyển trang kết quả sau lệnh tự nộp', 'warn');
              await writeRunnerState(stWatch);
            }).catch(() => {});
          }, 9000);
        }
      } catch (err) {
        const st2 = await readRunnerState();
        const t2 = st2.topics[key];
        if (t2) {
          t2.phase = 'ready_review';
          t2.statusText = 'Mất kết nối tab khi tự nộp - hãy bấm Mở tab để Nộp bài';
          t2.logs = QuizRunner.appendTopicLog(t2.logs, String(err?.message || err || t2.statusText), 'warn');
          await writeRunnerState(st2);
        }
      }
    }).catch(() => {});
  }, waitMs);
  runnerSubmitTimers.set(key, timer);
}

function scheduleRunnerAdvance(bitId, delaySec = 3) {
  const key = String(bitId || '');
  clearRunnerAdvanceTimer(key);
  const waitMs = Math.max(1000, Math.min(30000, Math.round((Number(delaySec) || 3) * 1000)));
  const timer = setTimeout(() => {
    runnerAdvanceTimers.delete(key);
    runnerQueued(async () => {
      const state = await readRunnerState();
      const topic = state.topics[key];
      if (!state.active || !topic || !topic.enabled || topic.paused || !state.autoAdvanceAfterScore) return;
      const lockouts = await readLockoutStatusesForState(state);
      const guard = QuizRunner.shouldGuardLockout(lockouts[key], state);
      if (guard.guard) {
        topic.paused = true;
        topic.phase = 'locked_guard';
        topic.pauseReason = guard.reason;
        topic.statusText = guard.reason;
        topic.nextAdvanceAt = 0;
        topic.logs = QuizRunner.appendTopicLog(topic.logs, guard.reason, 'danger');
        await writeRunnerState(state);
        return;
      }
      const targetUrl = QuizRunner.topicPracticeUrl(topic, state.host);
      topic.phase = 'opening';
      topic.nextAdvanceAt = 0;
      topic.statusText = 'Đang bấm Tiếp tục luyện tập...';
      topic.lastUpdatedAt = new Date().toISOString();
      topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Chuyển sang lượt mới (Tiếp tục luyện tập)', 'info');
      await writeRunnerState(state);

      const tab = await isTabAlive(topic.tabId);
      if (tab) {
        let sent = false;
        try {
          const res = await chrome.tabs.sendMessage(tab.id, {
            type: 'quizmaster_runner_cmd',
            action: 'continue_practice',
            bitId: key,
            targetUrl
          });
          sent = !!res?.ok;
        } catch {}
        if (!sent) {
          await chrome.tabs.update(tab.id, { url: targetUrl }).catch(() => {});
        }
      } else {
        await openOrReuseTopicTab(state, key, { activate: false, forceNavigate: true });
        await writeRunnerState(state);
      }
    }).catch(() => {});
  }, waitMs);
  runnerAdvanceTimers.set(key, timer);
}

function handleRunnerTabRemoved(tabId) {
  if (!Number.isInteger(tabId)) return;
  runnerQueued(async () => {
    const state = await readRunnerState();
    const topic = Object.values(state.topics).find(t => t.tabId === tabId);
    if (!topic) return;
    clearRunnerAdvanceTimer(topic.bitId);
    clearRunnerSubmitTimer(topic.bitId);
    topic.tabId = null;
    topic.windowId = null;
    topic.nextSubmitAt = 0;
    topic.nextAdvanceAt = 0;
    if (topic.phase !== 'completed' && topic.phase !== 'locked_guard') {
      topic.phase = 'idle';
      topic.statusText = 'Tab đã đóng';
    }
    topic.lastUpdatedAt = new Date().toISOString();
    topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Tab của chủ đề này đã đóng', 'warn');
    await writeRunnerState(state);
  }).catch(() => {});
}

async function handleRunnerMessage(message, sender) {
  if (typeof QuizRunner === 'undefined') throw new Error('QuizRunner chưa sẵn sàng.');
  const type = message.type;

  if (type === 'quizmaster_runner_get_state') {
    return runnerQueued(async () => {
      const state = await readRunnerState();
      let dirty = false;
      for (const topic of Object.values(state.topics)) {
        if (Number.isInteger(topic.tabId)) {
          const alive = await isTabAlive(topic.tabId);
          if (!alive) {
            topic.tabId = null;
            topic.windowId = null;
            if (topic.phase === 'opening' || topic.phase === 'filling' || topic.phase === 'ready_review') {
              topic.phase = 'idle';
              topic.statusText = 'Tab đã đóng';
            }
            dirty = true;
          }
        }
      }
      const saved = dirty ? await writeRunnerState(state) : state;
      const [lockouts, coverage] = await Promise.all([
        readLockoutStatusesForState(saved),
        readTopicCoverageForState(saved)
      ]);
      const manifestVersion = chrome.runtime?.getManifest?.()?.version || '3.4.67';
      return { ok: true, runnerApiVersion: '3.4.67', manifestVersion, state: saved, lockouts, coverage };
    });
  }

  if (type === 'quizmaster_runner_update_settings') {
    return runnerQueued(async () => {
      const state = await readRunnerState();
      const patch = message.settings || {};
      if (patch.host) state.host = QuizRunner.sanitizeHost(patch.host);
      if (typeof patch.autoAdvanceAfterScore === 'boolean') state.autoAdvanceAfterScore = patch.autoAdvanceAfterScore;
      if (typeof patch.autoFillOnLoad === 'boolean') state.autoFillOnLoad = patch.autoFillOnLoad;
      if (typeof patch.autoSubmit === 'boolean') state.autoSubmit = patch.autoSubmit;
      if (patch.autoSubmitDelaySec !== undefined) state.autoSubmitDelaySec = QuizRunner.clampSubmitDelaySec(patch.autoSubmitDelaySec);
      if (typeof patch.probeMode === 'boolean') state.probeMode = patch.probeMode;
      if (patch.autoNextDelaySec !== undefined) state.autoNextDelaySec = QuizRunner.clampDelaySec(patch.autoNextDelaySec);
      if (typeof patch.pauseOnLockoutDanger === 'boolean') state.pauseOnLockoutDanger = patch.pauseOnLockoutDanger;
      if (typeof patch.pauseWhenAllLocked === 'boolean') state.pauseWhenAllLocked = patch.pauseWhenAllLocked;
      let staggerIdx = 0;
      for (const topic of Object.values(state.topics)) {
        topic.topicKey = QuizRunner.topicKeyFor(topic.bitId, state.host);
        if (!state.autoSubmit) {
          clearRunnerSubmitTimer(topic.bitId);
          topic.nextSubmitAt = 0;
          if (topic.phase === 'submitting') {
            topic.phase = 'ready_review';
            const filled = topic.summary?.filled ?? topic.fillProgress.done;
            const total = topic.summary?.total || topic.fillProgress.total || 10;
            topic.statusText = `Đã điền ${filled}/${total} · Đã tắt tự nộp · Chờ bạn xem & Nộp bài`;
          }
        } else if (state.active && topic.enabled && !topic.paused && (topic.phase === 'ready_review' || (topic.phase === 'submitting' && !topic.nextSubmitAt)) && Number.isInteger(topic.tabId) && (topic.summary?.filled || topic.fillProgress?.done || 0) > 0) {
          const delaySec = QuizRunner.clampSubmitDelaySec(state.autoSubmitDelaySec);
          const extraMs = staggerIdx * 1200;
          staggerIdx++;
          topic.phase = 'submitting';
          topic.nextSubmitAt = Date.now() + delaySec * 1000 + extraMs;
          const totalSec = Math.ceil((delaySec * 1000 + extraMs) / 1000);
          topic.statusText = `Đã bật tự nộp · Tự bấm Nộp bài sau ${totalSec}s...`;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, `Bật tự nộp - hẹn nộp bài sau ${totalSec}s`, 'info');
          scheduleRunnerSubmit(topic.bitId, delaySec, extraMs);
        }
      }
      const saved = await writeRunnerState(state);
      const [lockouts, coverage] = await Promise.all([
        readLockoutStatusesForState(saved),
        readTopicCoverageForState(saved)
      ]);
      const manifestVersion = chrome.runtime?.getManifest?.()?.version || '3.4.67';
      return { ok: true, runnerApiVersion: '3.4.67', manifestVersion, state: saved, lockouts, coverage };
    });
  }

  if (type === 'quizmaster_runner_reset_stats') {
    return runnerQueued(async () => {
      const state = await readRunnerState();
      for (const topic of Object.values(state.topics)) {
        topic.roundsCompleted = 0;
        topic.lastScorePct = null;
        topic.lastCorrect = null;
        topic.lastTotal = null;
        topic.lastNewlyLocked = 0;
        topic.lastNewlyWrong = 0;
        topic.totalNewlyLocked = 0;
        topic.totalNewlyWrong = 0;
        topic.scoreHistory = [];
        topic.logs = [];
      }
      const saved = await writeRunnerState(state);
      return { ok: true, state: saved };
    });
  }

  if (type === 'quizmaster_runner_start') {
    return runnerQueued(async () => {
      const state = await readRunnerState();
      if (message.settings && typeof message.settings === 'object') {
        if (message.settings.host) state.host = QuizRunner.sanitizeHost(message.settings.host);
        if (typeof message.settings.autoAdvanceAfterScore === 'boolean') state.autoAdvanceAfterScore = message.settings.autoAdvanceAfterScore;
        if (typeof message.settings.autoFillOnLoad === 'boolean') state.autoFillOnLoad = message.settings.autoFillOnLoad;
        if (typeof message.settings.autoSubmit === 'boolean') state.autoSubmit = message.settings.autoSubmit;
        if (message.settings.autoSubmitDelaySec !== undefined) state.autoSubmitDelaySec = QuizRunner.clampSubmitDelaySec(message.settings.autoSubmitDelaySec);
        if (typeof message.settings.probeMode === 'boolean') state.probeMode = message.settings.probeMode;
        if (message.settings.autoNextDelaySec !== undefined) state.autoNextDelaySec = QuizRunner.clampDelaySec(message.settings.autoNextDelaySec);
        if (typeof message.settings.pauseOnLockoutDanger === 'boolean') state.pauseOnLockoutDanger = message.settings.pauseOnLockoutDanger;
        if (typeof message.settings.pauseWhenAllLocked === 'boolean') state.pauseWhenAllLocked = message.settings.pauseWhenAllLocked;
      }
      state.active = true;
      const [lockouts, coverage] = await Promise.all([
        readLockoutStatusesForState(state),
        readTopicCoverageForState(state)
      ]);
      const bitIds = Array.isArray(message.bitIds) && message.bitIds.length
        ? message.bitIds.map(String)
        : Object.keys(state.topics);

      let startedCount = 0;
      for (let i = 0; i < bitIds.length; i++) {
        const bitId = bitIds[i];
        const topic = state.topics[bitId];
        if (!topic || !topic.enabled) continue;
        clearRunnerAdvanceTimer(bitId);
        clearRunnerSubmitTimer(bitId);
        topic.nextSubmitAt = 0;
        const guard = QuizRunner.shouldGuardLockout(lockouts[bitId], state);
        if (guard.guard) {
          topic.paused = true;
          topic.phase = 'locked_guard';
          topic.pauseReason = guard.reason;
          topic.statusText = guard.reason;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, guard.reason, 'danger');
          continue;
        }
        const cov = coverage[bitId];
        if (state.pauseWhenAllLocked && cov && cov.total > 0 && cov.locked >= cov.total && (!topic.poolSize || cov.total >= topic.poolSize)) {
          topic.paused = true;
          topic.phase = 'completed';
          topic.pauseReason = 'Đã chốt 100% câu hỏi trong chủ đề này.';
          topic.statusText = `Đã chốt đủ ${cov.locked}/${cov.total} câu`;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Chủ đề đã chốt 100%, bỏ qua mở tab', 'ok');
          continue;
        }
        topic.paused = false;
        topic.pauseReason = '';
        if (startedCount > 0) await new Promise(r => setTimeout(r, 320));
        await openOrReuseTopicTab(state, bitId, { activate: false, triggerFill: true, windowId: sender?.tab?.windowId });
        await writeRunnerState(state);
        startedCount++;
      }
      const saved = await writeRunnerState(state);
      return { ok: true, startedCount, state: saved, lockouts, coverage };
    });
  }

  if (type === 'quizmaster_runner_stop') {
    return runnerQueued(async () => {
      clearAllRunnerAdvanceTimers();
      const state = await readRunnerState();
      state.active = false;
      for (const topic of Object.values(state.topics)) {
        topic.nextSubmitAt = 0;
        topic.nextAdvanceAt = 0;
        if (['opening', 'filling', 'advancing', 'submitting'].includes(topic.phase)) {
          topic.phase = 'paused';
          topic.statusText = 'Đã dừng theo yêu cầu';
        }
        topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Dừng trình chạy 3 Topic', 'warn');
        if (message.closeTabs && Number.isInteger(topic.tabId) && chrome.tabs?.remove) {
          await chrome.tabs.remove(topic.tabId).catch(() => {});
          topic.tabId = null;
          topic.windowId = null;
          topic.phase = 'idle';
          topic.statusText = 'Đã đóng tab';
        }
      }
      const saved = await writeRunnerState(state);
      return { ok: true, state: saved };
    });
  }

  if (type === 'quizmaster_runner_topic_action') {
    return runnerQueued(async () => {
      const state = await readRunnerState();
      const bitId = String(message.bitId || '').trim();
      const action = String(message.action || '').trim();
      const topic = state.topics[bitId];
      if (!topic) throw new Error(`Không tìm thấy chủ đề #${bitId}.`);

      if (action === 'hunt_topic') {
        state.active = true;
        state.probeMode = true;
        state.autoAdvanceAfterScore = true;
        for (const [otherId, other] of Object.entries(state.topics || {})) {
          if (otherId === bitId) continue;
          clearRunnerAdvanceTimer(otherId);
          clearRunnerSubmitTimer(otherId);
          other.paused = true;
          other.nextSubmitAt = 0;
          other.nextAdvanceAt = 0;
          if (other.phase !== 'idle' && other.phase !== 'completed' && other.phase !== 'lms_locked') {
            other.phase = 'paused';
            other.statusText = `Tạm dừng (đang dò riêng #${bitId})`;
          }
        }
        topic.enabled = true;
        topic.paused = false;
        topic.pauseReason = '';
        if (typeof message.questionKey === 'string' && message.questionKey.trim()) {
          topic.targetQuestionKey = message.questionKey.trim();
        }
        topic.logs = QuizRunner.appendTopicLog(topic.logs, `Bắt đầu dò riêng từng câu cho #${bitId} (chế độ 2 neo 20%+)`, 'info');
        await openOrReuseTopicTab(state, bitId, { activate: true, triggerFill: true, windowId: sender?.tab?.windowId });
        const saved = await writeRunnerState(state);
        const [lockouts, coverage] = await Promise.all([
          readLockoutStatusesForState(saved),
          readTopicCoverageForState(saved)
        ]);
        return { ok: true, state: saved, lockouts, coverage };
      }

      if (action === 'pin_question') {
        const qKey = String(message.questionKey || '').trim();
        topic.targetQuestionKey = qKey;
        if (qKey) {
          state.probeMode = true;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, `Ghim ưu tiên dò câu ${qKey.split(':').pop()}`, 'info');
        }
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      if (action === 'unpin_question') {
        topic.targetQuestionKey = '';
        topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Đã bỏ ghim câu ưu tiên dò', 'info');
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      if (action === 'pause') {
        clearRunnerAdvanceTimer(bitId);
        clearRunnerSubmitTimer(bitId);
        topic.paused = true;
        topic.nextSubmitAt = 0;
        topic.nextAdvanceAt = 0;
        topic.phase = 'paused';
        topic.statusText = 'Đã tạm dừng chủ đề này';
        topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Tạm dừng chủ đề', 'warn');
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      if (action === 'resume' || action === 'start_one') {
        const lockouts = await readLockoutStatusesForState(state);
        const guard = QuizRunner.shouldGuardLockout(lockouts[bitId], state);
        if (guard.guard && !message.force) {
          topic.paused = true;
          topic.phase = 'locked_guard';
          topic.pauseReason = guard.reason;
          topic.statusText = guard.reason;
          const saved = await writeRunnerState(state);
          return { ok: false, guarded: true, error: guard.reason, state: saved };
        }
        state.active = true;
        topic.enabled = true;
        topic.paused = false;
        topic.pauseReason = '';
        await openOrReuseTopicTab(state, bitId, { activate: false, triggerFill: true, windowId: sender?.tab?.windowId });
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      if (action === 'continue') {
        clearRunnerAdvanceTimer(bitId);
        // Bấm Tiếp tục LT = muốn chạy cả quy trình (điền theo Kho -> nộp): phải bật lại runner, nếu không trang đề mở ra chỉ ở chế độ xem.
        state.active = true;
        topic.enabled = true;
        topic.paused = false;
        topic.pauseReason = '';
        const targetUrl = QuizRunner.topicPracticeUrl(topic, state.host);
        const tab = await isTabAlive(topic.tabId);
        if (tab) {
          topic.phase = 'opening';
          topic.nextAdvanceAt = 0;
          topic.statusText = 'Đang chuyển sang Tiếp tục luyện tập...';
          topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Chủ động bấm Tiếp tục luyện tập', 'info');
          let sent = false;
          try {
            const res = await chrome.tabs.sendMessage(tab.id, {
              type: 'quizmaster_runner_cmd',
              action: 'continue_practice',
              bitId,
              targetUrl
            });
            sent = !!res?.ok;
          } catch {}
          if (!sent) await chrome.tabs.update(tab.id, { url: targetUrl });
        } else {
          await openOrReuseTopicTab(state, bitId, { activate: false, forceNavigate: true });
        }
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      if (action === 'fill_now') {
        const useProbe = state.probeMode === true;
        const loMap = useProbe ? await readLockoutStatusesForState(state) : {};
        const tab = await isTabAlive(topic.tabId);
        if (!tab) {
          await openOrReuseTopicTab(state, bitId, { activate: false, triggerFill: true, windowId: sender?.tab?.windowId });
        } else {
          topic.phase = 'filling';
          topic.statusText = useProbe ? 'Đang chạy Dò đáp án hệ thống (2 neo 20% + 1 thử)...' : 'Đang chạy Điền cả bài theo Kho...';
          topic.logs = QuizRunner.appendTopicLog(topic.logs, useProbe ? 'Chạy lại Dò đáp án hệ thống (2 neo + 1 thử)' : 'Chạy lại Điền cả bài theo Kho', 'info');
          let sent = false;
          try {
            const r = await chrome.tabs.sendMessage(tab.id, { type: 'quizmaster_runner_cmd', action: 'fill_all', bitId, probeMode: useProbe, focusKey: topic.targetQuestionKey || '', lockoutFailCount: Number(loMap[bitId]?.failCount) || 0 });
            sent = !!r?.ok;
          } catch {}
          if (!sent) {
            const targetUrl = QuizRunner.topicPracticeUrl(topic, state.host);
            topic.phase = 'opening';
            topic.statusText = 'Tab cũ mất kết nối - đang tải lại đề để điền...';
            topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Tab cũ chưa có script v3.4 - tự tải lại đề', 'warn');
            await chrome.tabs.update(tab.id, { url: targetUrl });
          }
        }
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      if (action === 'focus_tab') {
        let tab = await isTabAlive(topic.tabId);
        if (!tab) {
          tab = await openOrReuseTopicTab(state, bitId, { activate: true, triggerFill: false });
        } else {
          await chrome.tabs.update(tab.id, { active: true });
          if (Number.isInteger(tab.windowId) && chrome.windows?.update) {
            await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
          }
          chrome.tabs.sendMessage(tab.id, { type: 'quizmaster_runner_cmd', action: 'focus_submit', bitId }).catch(() => {});
        }
        const saved = await writeRunnerState(state);
        return { ok: true, tabId: tab?.id || null, state: saved };
      }

      if (action === 'refresh') {
        const tab = await isTabAlive(topic.tabId);
        if (tab) {
          chrome.tabs.sendMessage(tab.id, { type: 'quizmaster_runner_cmd', action: 'snapshot', bitId }).catch(() => {});
        }
        const saved = await writeRunnerState(state);
        return { ok: true, state: saved };
      }

      throw new Error(`Hành động không hợp lệ: ${action}`);
    });
  }

  if (type === 'quizmaster_runner_tile_windows') {
    return runnerQueued(async () => {
      if (!chrome.windows?.create) throw new Error('Trình duyệt không hỗ trợ chia 3 cửa sổ song song.');
      const state = await readRunnerState();
      const bitIds = Object.keys(state.topics);
      const rects = QuizRunner.buildTiledWindowBounds(message.workArea || {}, bitIds.length);
      for (let i = 0; i < bitIds.length; i++) {
        const bitId = bitIds[i];
        const topic = state.topics[bitId];
        const rect = rects[i];
        const targetUrl = QuizRunner.topicPracticeUrl(topic, state.host);
        let tab = await isTabAlive(topic.tabId);
        if (!tab) {
          const createdWin = await chrome.windows.create({
            url: targetUrl,
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            focused: i === 0
          });
          const winTab = createdWin?.tabs?.[0] || null;
          topic.windowId = createdWin?.id ?? null;
          topic.tabId = winTab?.id ?? null;
          topic.url = targetUrl;
          topic.phase = 'opening';
          topic.statusText = 'Đang mở trong cửa sổ song song...';
        } else {
          let singleTabWin = false;
          if (Number.isInteger(tab.windowId) && chrome.windows?.get) {
            try {
              const win = await chrome.windows.get(tab.windowId, { populate: true });
              singleTabWin = (win?.tabs?.length || 0) === 1;
            } catch {}
          }
          if (singleTabWin && chrome.windows?.update) {
            await chrome.windows.update(tab.windowId, {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              state: 'normal',
              focused: i === 0
            });
            topic.windowId = tab.windowId;
          } else {
            const movedWin = await chrome.windows.create({
              tabId: tab.id,
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
              focused: i === 0
            });
            topic.windowId = movedWin?.id ?? tab.windowId;
          }
        }
        topic.logs = QuizRunner.appendTopicLog(topic.logs, `Xếp cửa sổ cột ${i + 1}/3`, 'info');
      }
      const saved = await writeRunnerState(state);
      return { ok: true, state: saved };
    });
  }

  if (type === 'quizmaster_runner_hello') {
    return runnerQueued(async () => {
      const tabId = sender?.tab?.id ?? null;
      const windowId = sender?.tab?.windowId ?? null;
      const pageUrl = message.url || sender?.url || '';
      const info = QuizRunner.parseUrlInfo(pageUrl, message.bodySnippet || '', Number(message.questionCount) || 0);
      const state = await readRunnerState();
      const topic = findTopicByTabOrBit(state, tabId, message.bitId || info.bitId);
      if (!topic) return { ok: true, managed: false };

      if (Number.isInteger(tabId)) topic.tabId = tabId;
      if (Number.isInteger(windowId)) topic.windowId = windowId;
      topic.url = pageUrl;
      topic.pageKind = info.pageKind;
      topic.lastUpdatedAt = new Date().toISOString();

      if (info.pageKind === 'lms_locked') {
        clearRunnerAdvanceTimer(topic.bitId);
        topic.paused = true;
        topic.phase = 'lms_locked';
        topic.pauseReason = info.lockMessage || 'Hệ thống learning2ne1.com đang khóa chủ đề này.';
        topic.statusText = `Hệ thống LMS đã khóa: ${topic.pauseReason}`;
        topic.nextAdvanceAt = 0;
        topic.logs = QuizRunner.appendTopicLog(topic.logs, topic.statusText, 'danger');
        await writeRunnerState(state);
        sendNotification({
          title: `QuizMaster - LMS khóa ${topic.title}`,
          message: topic.pauseReason
        }).catch(() => {});
        return { ok: true, managed: true, bitId: topic.bitId, command: 'none' };
      }

      if (info.pageKind === 'login') {
        clearRunnerAdvanceTimer(topic.bitId);
        topic.paused = true;
        topic.phase = 'login_required';
        topic.statusText = 'Phiên đăng nhập hết hạn - hãy đăng nhập lại learning2ne1.com';
        topic.logs = QuizRunner.appendTopicLog(topic.logs, 'Yêu cầu đăng nhập lại LMS', 'danger');
        await writeRunnerState(state);
        sendNotification({
          title: 'QuizMaster 3 Topic - Cần đăng nhập',
          message: `Chủ đề ${topic.title} bị chuyển về trang đăng nhập.`
        }).catch(() => {});
        return { ok: true, managed: true, bitId: topic.bitId, command: 'none' };
      }

      if (info.pageKind === 'practice') {
        clearRunnerAdvanceTimer(topic.bitId);
        topic.nextAdvanceAt = 0;
        if (state.active && topic.enabled && !topic.paused && state.autoFillOnLoad) {
          const lockouts = await readLockoutStatusesForState(state);
          const guard = QuizRunner.shouldGuardLockout(lockouts[topic.bitId], state);
          if (guard.guard) {
            topic.paused = true;
            topic.phase = 'locked_guard';
            topic.pauseReason = guard.reason;
            topic.statusText = guard.reason;
            topic.logs = QuizRunner.appendTopicLog(topic.logs, guard.reason, 'danger');
            await writeRunnerState(state);
            return { ok: true, managed: true, bitId: topic.bitId, command: 'snapshot' };
          }
          const useProbe = state.probeMode === true;
          topic.phase = 'filling';
          topic.statusText = useProbe ? 'Đề đã mở - đang Dò đáp án hệ thống (2 neo 20% + 1 thử)...' : 'Đề đã mở - đang tự Điền cả bài theo Kho...';
          topic.logs = QuizRunner.appendTopicLog(topic.logs, useProbe ? 'Đề mới sẵn sàng - bắt đầu Dò đáp án hệ thống (2 neo + 1 thử)' : 'Đề mới sẵn sàng - bắt đầu Điền cả bài theo Kho', 'info');
          await writeRunnerState(state);
          return { ok: true, managed: true, bitId: topic.bitId, command: 'fill_all', probeMode: useProbe, focusKey: topic.targetQuestionKey || '', lockoutFailCount: Number(lockouts[topic.bitId]?.failCount) || 0 };
        }
        await writeRunnerState(state);
        return { ok: true, managed: true, bitId: topic.bitId, command: 'snapshot' };
      }

      if (info.pageKind === 'course') {
        if (state.active && topic.enabled && !topic.paused) {
          const targetUrl = QuizRunner.topicPracticeUrl(topic, state.host);
          topic.phase = 'opening';
          topic.statusText = 'Đang bấm vào bài luyện tập...';
          await writeRunnerState(state);
          return { ok: true, managed: true, bitId: topic.bitId, command: 'continue_practice', targetUrl };
        }
        await writeRunnerState(state);
        return { ok: true, managed: true, bitId: topic.bitId, command: 'snapshot' };
      }

      if (info.pageKind === 'score') {
        topic.phase = 'scored';
        topic.statusText = 'Đang đọc điểm % và suy luận đáp án...';
        await writeRunnerState(state);
        return { ok: true, managed: true, bitId: topic.bitId, command: 'capture_score' };
      }

      await writeRunnerState(state);
      return { ok: true, managed: true, bitId: topic.bitId, command: 'snapshot' };
    });
  }

  if (type === 'quizmaster_runner_report') {
    return runnerQueued(async () => {
      const tabId = sender?.tab?.id ?? null;
      const windowId = sender?.tab?.windowId ?? null;
      const pageUrl = message.url || sender?.url || '';
      const info = QuizRunner.parseUrlInfo(pageUrl);
      const state = await readRunnerState();
      const topic = findTopicByTabOrBit(state, tabId, message.bitId || info.bitId);
      if (!topic) return { ok: true, ignored: true };

      if (Number.isInteger(tabId)) topic.tabId = tabId;
      if (Number.isInteger(windowId)) topic.windowId = windowId;
      if (pageUrl) topic.url = pageUrl;
      if (message.pageKind || info.pageKind) topic.pageKind = message.pageKind || info.pageKind;
      if (message.timerText !== undefined) topic.timerText = String(message.timerText || '');
      if (Number.isFinite(Number(message.timeLimitSec))) topic.timeLimitSec = Number(message.timeLimitSec);
      if (message.attemptId !== undefined) topic.attemptId = String(message.attemptId || '');
      if (Array.isArray(message.questions)) {
        topic.questions = message.questions.slice(0, 30);
        topic.summary = QuizRunner.summarizeQuestions(topic.questions);
      }
      if (message.fillProgress && typeof message.fillProgress === 'object') {
        topic.fillProgress = {
          done: Math.max(0, Number(message.fillProgress.done) || 0),
          total: Math.max(0, Number(message.fillProgress.total) || 0)
        };
      }
      topic.lastUpdatedAt = new Date().toISOString();

      const event = String(message.event || 'snapshot');
      if (event === 'filling_progress') {
        topic.phase = 'filling';
        topic.statusText = `Đang điền theo Kho (${topic.fillProgress.done}/${topic.fillProgress.total || 10})...`;
      } else if (event === 'ready_review') {
        clearRunnerSubmitTimer(topic.bitId);
        topic.nextAdvanceAt = 0;
        const filled = topic.summary?.filled ?? topic.fillProgress.done;
        const total = topic.summary?.total || topic.fillProgress.total || 10;
        const est = topic.summary?.safeScoreEst ?? 0;
        if (state.active && state.autoSubmit === true && topic.enabled && !topic.paused && filled > 0) {
          const delaySec = QuizRunner.clampSubmitDelaySec(state.autoSubmitDelaySec);
          topic.phase = 'submitting';
          topic.nextSubmitAt = Date.now() + delaySec * 1000;
          topic.statusText = `Đã điền ${filled}/${total} · Tự nộp bài sau ${delaySec}s...`;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, `Điền xong ${filled}/${total} (chắc >=${est}%) - hẹn tự nộp sau ${delaySec}s`, 'ready');
          scheduleRunnerSubmit(topic.bitId, delaySec);
        } else {
          topic.phase = 'ready_review';
          topic.nextSubmitAt = 0;
          if (typeof message.probeSummary === 'string' && message.probeSummary.trim()) {
            topic.lastProbeSummary = message.probeSummary.trim();
            topic.statusText = `${topic.lastProbeSummary} · Chờ nộp bài`;
            topic.logs = QuizRunner.appendTopicLog(topic.logs, topic.lastProbeSummary, 'ready');
          } else {
            topic.statusText = `Đã điền ${filled}/${total} · Dự kiến chắc ≥${est}% · Chờ bạn xem & Nộp bài`;
            topic.logs = QuizRunner.appendTopicLog(topic.logs, `Điền xong ${filled}/${total} câu (dự kiến ≥${est}%) - chờ nộp bài`, 'ready');
          }
        }
      } else if (event === 'score_recorded') {
        clearRunnerSubmitTimer(topic.bitId);
        topic.nextSubmitAt = 0;
        const pct = Number(message.scorePct);
        const correct = Number(message.correct);
        const total = Number(message.total);
        const newlyLocked = Math.max(0, Number(message.newlyLocked) || 0);
        const newlyWrong = Math.max(0, Number(message.newlyFlaggedWrong) || 0);
        topic.roundsCompleted = (topic.roundsCompleted || 0) + 1;
        topic.lastScorePct = Number.isFinite(pct) ? pct : null;
        topic.lastCorrect = Number.isFinite(correct) ? correct : null;
        topic.lastTotal = Number.isFinite(total) ? total : null;
        topic.lastNewlyLocked = newlyLocked;
        topic.lastNewlyWrong = newlyWrong;
        topic.totalNewlyLocked = (topic.totalNewlyLocked || 0) + newlyLocked;
        topic.totalNewlyWrong = (topic.totalNewlyWrong || 0) + newlyWrong;
        topic.scoreHistory = [
          ...(topic.scoreHistory || []),
          {
            pct: topic.lastScorePct,
            correct: topic.lastCorrect,
            total: topic.lastTotal,
            newlyLocked,
            newlyWrong,
            at: topic.lastUpdatedAt
          }
        ].slice(-12);
        const logParts = [`Ghi nhận ${topic.lastScorePct ?? '?'}% (${topic.lastCorrect ?? '?'}/${topic.lastTotal ?? '?'})`];
        if (newlyLocked) logParts.push(`+${newlyLocked} câu chốt`);
        if (newlyWrong) logParts.push(`+${newlyWrong} loại trừ`);
        topic.logs = QuizRunner.appendTopicLog(topic.logs, logParts.join(' · '), (topic.lastScorePct ?? 0) >= 80 ? 'ok' : 'warn');

        if (topic.targetQuestionKey) {
          const ansStore = await chrome.storage.local.get(QuizAI.ANSWERS_KEY).catch(() => ({}));
          const pinnedAns = ansStore?.[QuizAI.ANSWERS_KEY]?.[topic.targetQuestionKey];
          if (pinnedAns && !pinnedAns.deleted && pinnedAns.locked) {
            topic.logs = QuizRunner.appendTopicLog(topic.logs, `Đã chốt được đáp án chuẩn cho câu ghim ${topic.targetQuestionKey.split(':').pop()} - tự chuyển câu tiếp theo`, 'ok');
            topic.targetQuestionKey = '';
          }
        }

        const [lockouts, coverage] = await Promise.all([
          readLockoutStatusesForState(state),
          readTopicCoverageForState(state)
        ]);
        const guard = QuizRunner.shouldGuardLockout(lockouts[topic.bitId], state);
        const cov = coverage[topic.bitId];
        const allLocked = !!(state.pauseWhenAllLocked && cov && cov.total > 0 && cov.locked >= cov.total && (!topic.poolSize || cov.total >= topic.poolSize));

        if (guard.guard) {
          clearRunnerAdvanceTimer(topic.bitId);
          topic.paused = true;
          topic.phase = 'locked_guard';
          topic.pauseReason = guard.reason;
          topic.statusText = guard.reason;
          topic.nextAdvanceAt = 0;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, guard.reason, 'danger');
          sendNotification({
            title: `QuizMaster - Dừng bảo vệ ${topic.title}`,
            message: guard.reason
          }).catch(() => {});
        } else if (allLocked) {
          clearRunnerAdvanceTimer(topic.bitId);
          topic.paused = true;
          topic.phase = 'completed';
          topic.pauseReason = 'Đã chốt 100% đáp án cho chủ đề này.';
          topic.statusText = `Hoàn tất! Đã chốt ${cov.locked}/${cov.total} câu`;
          topic.nextAdvanceAt = 0;
          topic.logs = QuizRunner.appendTopicLog(topic.logs, `Hoàn tất chốt 100% (${cov.locked}/${cov.total})`, 'ok');
          sendNotification({
            title: `QuizMaster - Chốt 100% ${topic.title}`,
            message: `Đã chốt đủ ${cov.locked}/${cov.total} câu hỏi cho chủ đề này.`
          }).catch(() => {});
        } else if (state.active && topic.enabled && !topic.paused && state.autoAdvanceAfterScore) {
          const delaySec = QuizRunner.clampDelaySec(state.autoNextDelaySec);
          topic.phase = 'advancing';
          topic.nextAdvanceAt = Date.now() + delaySec * 1000;
          topic.statusText = `Đạt ${topic.lastScorePct ?? '?'}% · Bấm Tiếp tục luyện tập sau ${delaySec}s...`;
          scheduleRunnerAdvance(topic.bitId, delaySec);
        } else {
          topic.phase = 'scored';
          topic.nextAdvanceAt = 0;
          topic.statusText = `Đã ghi nhận ${topic.lastScorePct ?? '?'}% · Bấm Tiếp tục LT để sang lượt mới`;
        }
      } else if (event === 'lms_locked') {
        clearRunnerAdvanceTimer(topic.bitId);
        topic.paused = true;
        topic.phase = 'lms_locked';
        topic.pauseReason = String(message.lockMessage || 'Hệ thống learning2ne1.com đang khóa chủ đề này.');
        topic.statusText = `Hệ thống LMS đã khóa: ${topic.pauseReason}`;
        topic.nextAdvanceAt = 0;
        topic.logs = QuizRunner.appendTopicLog(topic.logs, topic.statusText, 'danger');
        sendNotification({
          title: `QuizMaster - LMS khóa ${topic.title}`,
          message: topic.pauseReason
        }).catch(() => {});
      } else if (event === 'error') {
        topic.phase = 'error';
        topic.statusText = String(message.error || 'Lỗi không xác định');
        topic.logs = QuizRunner.appendTopicLog(topic.logs, topic.statusText, 'danger');
      }

      const saved = await writeRunnerState(state);
      return { ok: true, state: saved };
    });
  }

  throw new Error(`Lệnh runner không hợp lệ: ${type}`);
}

// ---------- Suy luận Đúng/Sai từ điểm % nộp bài & tự động Chốt / Loại trừ ----------
function filterCleanAttempts(list) {
  return (Array.isArray(list) ? list : []).filter(a => a && !QuizVerifier.isLegacyPoisonedBanner80Attempt?.(a));
}

// Kho lượt cũ: lượt vượt quá 500 lượt mới nhất được giữ lại (tối đa 10000 lượt tổng), không bị xóa.
const ATTEMPT_ARCHIVE_KEY = 'quizmaster_attempts_archive';
async function archiveAttempts(list, opts = {}) {
  if (!Array.isArray(list) || !list.length) return;
  const d = await chrome.storage.local.get(ATTEMPT_ARCHIVE_KEY);
  await chrome.storage.local.set({ [ATTEMPT_ARCHIVE_KEY]: QuizSync.mergeArchive(d[ATTEMPT_ARCHIVE_KEY] || [], list, opts) });
}

async function recomputeDeduction(extraAttempt = null) {
  const d = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank', QuizAI.ANSWERS_KEY, 'quizmaster_attempts']);
  const rawAttempts = Array.isArray(d.quizmaster_attempts) ? [...d.quizmaster_attempts] : [];
  const attempts = filterCleanAttempts(rawAttempts);
  if (extraAttempt?.id && !QuizVerifier.isLegacyPoisonedBanner80Attempt?.(extraAttempt) && !attempts.some(a => a.id === extraAttempt.id)) {
    attempts.unshift(extraAttempt);
  }
  let { active: trimmed, overflow: attemptOverflow } = QuizSync.splitAttempts(attempts);
  try { await archiveAttempts(attemptOverflow); }
  catch (e) {
    // Kho lượt cũ lỗi (vd hết dung lượng): giữ nguyên các lượt thay vì cắt, để lượt vừa nộp không bao giờ bị mất.
    console.warn('archiveAttempts failed, keeping overflow in the active list', e);
    trimmed = [...trimmed, ...attemptOverflow];
  }
  const split = QuizCore.splitBanks(d.quizmaster_bank || {}, d.quizmaster_raw_bank || {});
  const questionsByKey = {};
  const serverProven = {};
  const priorProven = {};
  const curAnswers = d[QuizAI.ANSWERS_KEY] || {};
  for (const q of split.all) {
    const k = QuizCore.keyOf(q);
    questionsByKey[k] = q;
    const sv = QuizCore.answerValueOf(q);
    if (sv) {
      const sig = QuizVerifier.canonicalAnswer(q, sv);
      if (sig) serverProven[k] = { sig, value: sv };
    }
    const a = curAnswers[k];
    // Người dùng đã tự kiểm tra và chốt đè lên kết luận Sai của bộ suy luận: coi như đáp án máy chủ (Tier 0).
    if (!serverProven[k] && a && !a.deleted && a.locked && a.userVerified && a.value) {
      const sig = QuizVerifier.canonicalAnswer(q, a.value);
      if (sig) serverProven[k] = { sig, value: a.value };
    }
    if (!serverProven[k] && a && !a.deleted && a.locked && a.provenBy === 'math' && a.verify?.verdict !== 'proven_wrong' && a.value) {
      const sig = QuizVerifier.canonicalAnswer(q, a.value);
      if (sig) priorProven[k] = { sig, value: a.value, reason: a.proofReason || 'Đã chứng minh % từ trước', direct: !!a.proofDirect };
    }
  }
  const archive = (await chrome.storage.local.get(ATTEMPT_ARCHIVE_KEY))[ATTEMPT_ARCHIVE_KEY] || [];
  const deduction = QuizVerifier.solveAttempts(QuizVerifier.withFullScoreAttempts(trimmed, archive), { questionsByKey, serverProven, priorProven });
  const nowIso = new Date().toISOString();
  const reconciled = QuizVerifier.reconcileDraftsWithDeduction(d[QuizAI.ANSWERS_KEY] || {}, deduction, {
    questionsByKey,
    nextDraft: QuizSync.nextDraft,
    nowIso
  });
  const { answers, auditEvents, newlyLocked, newlyUnlocked, newlyFlaggedWrong } = reconciled;

  await chrome.storage.local.set({
    quizmaster_attempts: trimmed,
    quizmaster_deduction: deduction,
    [QuizAI.ANSWERS_KEY]: answers
  });
  if (auditEvents.length && typeof QuizDB !== 'undefined' && typeof QuizDB.recordAudit === 'function') {
    for (const ev of auditEvents) {
      try { await QuizDB.recordAudit(ev.key, ev); } catch {}
    }
  }
  return { deduction, newlyLocked, newlyUnlocked, newlyFlaggedWrong, totalAttempts: trimmed.length };
}

async function recordAndSolveAttempt(attempt) {
  if (!attempt || !Array.isArray(attempt.items) || !attempt.items.length) throw new Error('Dữ liệu lượt nộp bài không đầy đủ.');
  return recomputeDeduction(attempt);
}

// ---------- Đồng bộ nhóm (Supabase): xem sync.js ----------
const queued = fn => { const p = bankWrites.then(fn); bankWrites = p.catch(() => {}); return p; };
const syncStore = {
  getState: async () => (await chrome.storage.local.get(QuizSync.STATE_KEY))[QuizSync.STATE_KEY] || {},
  setState: state => chrome.storage.local.set({ [QuizSync.STATE_KEY]: state }),
  listOutbox: async () => (typeof QuizDB !== 'undefined' && typeof QuizDB.listOutbox === 'function' ? QuizDB.listOutbox() : []),
  read: async () => {
    const d = await chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank', QuizAI.ANSWERS_KEY, QuizSync.DELETED_KEY, 'quizmaster_bits', 'quizmaster_docs', 'quizmaster_attempts', 'quizmaster_meta']);
    return { raw: d.quizmaster_raw_bank || {}, bank: d.quizmaster_bank || {}, answers: d[QuizAI.ANSWERS_KEY] || {}, deleted: d[QuizSync.DELETED_KEY] || {}, bits: d.quizmaster_bits || {}, docs: d.quizmaster_docs || [], attempts: filterCleanAttempts(d.quizmaster_attempts), meta: d.quizmaster_meta || null };
  },
  readArchive: async () => (await chrome.storage.local.get(ATTEMPT_ARCHIVE_KEY))[ATTEMPT_ARCHIVE_KEY] || [],
  applyArchive: (list, opts = {}) => queued(() => archiveAttempts(list, opts)),
  markArchivePushed: ids => queued(async () => {
    const set = new Set(ids || []);
    const cur = (await chrome.storage.local.get(ATTEMPT_ARCHIVE_KEY))[ATTEMPT_ARCHIVE_KEY] || [];
    await chrome.storage.local.set({ [ATTEMPT_ARCHIVE_KEY]: cur.map(a => (set.has(a?.id) ? { ...a, _r: 1 } : a)) });
  }),
  apply: ({ newRaw, newAnswers, newDeleted = {}, newBits = {}, newDocs = [], newAttempts = [], newMeta = undefined }) => queued(async () => {
    const d = await chrome.storage.local.get(['quizmaster_raw_bank', QuizAI.ANSWERS_KEY, QuizSync.DELETED_KEY, 'quizmaster_bits', 'quizmaster_docs', 'quizmaster_attempts', 'quizmaster_meta']);
    const docMap = new Map((d.quizmaster_docs || []).map(x => [x.id, x]));
    for (const doc of newDocs) if (doc?.id) docMap.set(doc.id, doc);
    const attMap = new Map(filterCleanAttempts(d.quizmaster_attempts).map(x => [x.id, x]));
    for (const att of filterCleanAttempts(newAttempts)) if (att?.id) attMap.set(att.id, att);
    let { active: mergedAttempts, overflow: attemptOverflow } = QuizSync.splitAttempts([...attMap.values()]);
    try { await archiveAttempts(attemptOverflow); }
    catch (e) { console.warn('archiveAttempts failed, keeping overflow in the active list', e); mergedAttempts = [...mergedAttempts, ...attemptOverflow]; }
    await chrome.storage.local.set({
      quizmaster_raw_bank: QuizCore.rawBankFrom(d.quizmaster_raw_bank, newRaw.map(QuizCore.toRaw)),
      [QuizAI.ANSWERS_KEY]: { ...(d[QuizAI.ANSWERS_KEY] || {}), ...newAnswers },
      [QuizSync.DELETED_KEY]: { ...(d[QuizSync.DELETED_KEY] || {}), ...newDeleted },
      quizmaster_bits: { ...(d.quizmaster_bits || {}), ...newBits },
      quizmaster_docs: [...docMap.values()],
      quizmaster_attempts: mergedAttempts,
      ...(newMeta !== undefined ? { quizmaster_meta: newMeta } : {})
    });
    updateBadge().catch(() => {});
    const pulledHasLockedWrong = Object.values(newAnswers || {}).some(a => a && !a.deleted && a.verify?.verdict === 'proven_wrong' && (a.locked || a.provenBy === 'math' || a.proofReason));
    if (newAttempts.length || pulledHasLockedWrong || (mergedAttempts.length && Object.keys(newAnswers || {}).length)) {
      await recomputeDeduction();
    }
  })
};
// Bản clone từ GitHub không có config.js: lấy cấu hình Kho mặc định (URL, khóa publishable, nhóm) từ chính trang deploy của dự án,
// lưu lại để lần sau dùng ngay, rồi tự đồng bộ giống bản deploy. Chỉ nhận URL *.supabase.co và không bao giờ ghi đè cấu hình dựng sẵn.
const REMOTE_PRESET_URL = 'https://quizmaster-ttdpt.vercel.app/config.js';
async function fetchSharedPreset() {
  const res = await fetch(REMOTE_PRESET_URL, { cache: 'no-store' });
  const m = res?.ok ? String(await res.text()).match(/QM_WEB_CONFIG\s*=\s*(\{[^;]*\})/) : null;
  const raw = m ? JSON.parse(m[1]) : null;
  if (raw && /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(raw.url || '') && /^(sb_publishable_|eyJ)[\w.-]+$/.test(raw.anonKey || '')) {
    return { url: raw.url, anonKey: raw.anonKey, defaultGroup: QuizSync.GROUP_RE.test(raw.defaultGroup || '') ? raw.defaultGroup : '', defaultRole: raw.defaultRole === 'viewer' ? 'viewer' : 'editor' };
  }
  return null;
}
async function ensurePreset() {
  const cur = globalThis.QM_WEB_CONFIG || {};
  if (cur.url) return cur;
  try {
    const store = (await chrome.storage.local.get('qm_remote_preset')).qm_remote_preset;
    if (store?.url) { globalThis.QM_WEB_CONFIG = store; return store; }
    const preset = await fetchSharedPreset();
    if (preset) {
      globalThis.QM_WEB_CONFIG = preset;
      await chrome.storage.local.set({ qm_remote_preset: preset }).catch(() => {});
      return preset;
    }
  } catch {}
  return cur;
}

async function resolveEffectiveSyncSettings(saved, { persist = false } = {}) {
  const preset = await ensurePreset();
  const presetUrl = preset.url || '';
  const presetKey = preset.anonKey || '';
  if (!saved?.group && !saved?.leftDefault && !saved?.customServer && QuizSync.GROUP_RE.test(preset.defaultGroup || '')) {
    const next = {
      url: presetUrl,
      anonKey: presetKey,
      group: preset.defaultGroup,
      enabled: true,
      joinedViaInvite: true,
      role: preset.defaultRole || 'editor',
      explicitViewer: false,
      leftDefault: false,
      handle: saved?.handle || ''
    };
    if (persist) {
      await chrome.storage.local.set({ [QuizSync.SETTINGS_KEY]: next }).catch(() => {});
    }
    return next;
  }
  if (saved?.group) {
    const next = {
      ...saved,
      ...(presetUrl && !saved.customServer ? { url: presetUrl, anonKey: presetKey } : {})
    };
    if (saved.group === preset.defaultGroup && saved.role === 'viewer' && !saved.explicitViewer && preset.defaultRole === 'editor') {
      next.role = 'editor';
      if (persist) {
        await chrome.storage.local.set({ [QuizSync.SETTINGS_KEY]: next }).catch(() => {});
      }
    }
    return next;
  }
  // Chưa có nhóm: máy chủ lấy từ liên kết mời (customServer) hoặc người dùng tự nhập thắng cấu hình dựng sẵn.
  const own = saved?.url ? { url: saved.url, anonKey: saved.anonKey, customServer: !!saved.customServer } : null;
  return { ...((saved?.customServer || !presetUrl) && own ? own : presetUrl ? { url: presetUrl, anonKey: presetKey } : {}), enabled: false };
}

let syncing = null, syncTimer = null;
function runSync(force, reset) {
  if (syncing) return syncing;
  syncing = (async () => {
    if (reset) await syncStore.setState({});
    const saved = (await chrome.storage.local.get(QuizSync.SETTINGS_KEY))[QuizSync.SETTINGS_KEY];
    const settings = await resolveEffectiveSyncSettings(saved, { persist: true });
    if (!settings?.enabled) return { ok: false, skipped: true, error: 'Chưa bật đồng bộ nhóm.' };
    try { return { ok: true, ...(await QuizSync.run(settings, syncStore, (u, o) => fetch(u, o))) }; }
    catch (error) {
      const state = await syncStore.getState();
      await syncStore.setState({ ...state, error: String(error.message || error), errorAt: new Date().toISOString() });
      return { ok: false, error: String(error.message || error) };
    }
  })().finally(() => { syncing = null; });
  return syncing;
}
async function syncIfStale(maxAgeMs = 25000) {
  const [st, d] = await Promise.all([
    syncStore.getState(),
    chrome.storage.local.get(['quizmaster_raw_bank', 'quizmaster_bank'])
  ]);
  const lastAt = Date.parse(st?.last?.at || '') || 0;
  const emptyLocal = !Object.keys(d.quizmaster_raw_bank || {}).length && !Object.keys(d.quizmaster_bank || {}).length;
  if (emptyLocal || !lastAt || (Date.now() - lastAt) >= maxAgeMs) {
    return runSync(false, emptyLocal);
  }
  return { ok: true, fresh: true };
}
// Gộp nhiều thay đổi liên tiếp thành một lần đồng bộ.
function scheduleSync(ms = 800) { clearTimeout(syncTimer); syncTimer = setTimeout(() => runSync(), ms); }
chrome.alarms?.get('qm-sync').then(a => {
  if (!a || a.periodInMinutes > 1) chrome.alarms.create('qm-sync', { periodInMinutes: 1 });
});
chrome.alarms?.onAlarm.addListener(a => { if (a.name === 'qm-sync') runSync(); });
