/* Đồng bộ Kho câu hỏi giữa nhiều người qua Supabase (bảng kho_items, tách nhóm bằng mã nhóm dạng số + mã mời động QR 6 số 40s).
   Chỉ đồng bộ: câu hỏi, đáp án Kho (chốt/tạm), đáp án máy chủ đã xác nhận, chủ đề và giáo trình. KHÔNG đồng bộ API key.
   Chạy trong background (fetch bằng host_permissions nên không dính CORS). Logic thuần, test bằng Node. */
(function (root) {
  'use strict';
  const Q = root.QuizCore || (typeof require !== 'undefined' ? require('./quiz-core.js') : null);
  const SETTINGS_KEY = 'quizmaster_sync', STATE_KEY = 'quizmaster_sync_state', DELETED_KEY = 'quizmaster_deleted';
  const GROUP_RE = /^[A-Za-z0-9_-]{8,64}$/;
  const TOTP_RE = /^\d{6}$/;
  const TOTP_STEP_SEC = 40;
  const URL_RE = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i;
  const PAGE = 1000, CHUNK = 200, BITS_KEY = '__bits__', DOCS_KEY = '__docs__', INVITE_KEY = '__invite__', ATTEMPTS_KEY = '__attempts__', META_KEY = '__meta__';

  // Tách Trang test khỏi Trang thật: câu quét từ test.learning2ne1.com (key "site:test.learning2ne1.com:...")
  // chỉ đi vào nhóm riêng "<mã nhóm>-test", không bao giờ vào/ra nhóm thật. Phiên nhập mã "...-test" chỉ thấy câu của Trang test.
  const TEST_KEY_PREFIX = 'site:test.learning2ne1.com:', TEST_SUFFIX = '-test';
  const isTestKey = key => String(key || '').startsWith(TEST_KEY_PREFIX);
  const isTestGroup = group => String(group || '').endsWith(TEST_SUFFIX);
  const testGroupOf = group => (isTestGroup(group) ? '' : (group + TEST_SUFFIX).length <= 64 ? group + TEST_SUFFIX : '');
  const live = d => (d && !d.deleted ? d : null);
  const stamp = d => Date.parse(d?.lockedAt || d?.at || '') || 0;
  const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + s.length; };

  // ---------- Kho lượt cũ (lưu tới 10000 lượt) ----------
  // 500 lượt mới nhất vẫn nằm trong dòng __attempts__ (bộ suy luận dùng). Lượt cũ hơn chuyển sang "kho lượt cũ":
  // trên Supabase là các dòng bất biến __attarch__:<mã> mỗi dòng tối đa 250 lượt, ở máy là danh sách riêng.
  const ATTEMPT_ACTIVE_CAP = 500, ATTEMPT_TOTAL_CAP = 10000, ARCH_CHUNK = 250, ARCH_PREFIX = '__attarch__:';
  const byNewest = (a, b) => String(b.at || '').localeCompare(String(a.at || ''));
  const slimAttempt = a => ({
    id: a.id, at: a.at, topicKey: a.topicKey || '', correct: a.correct, total: a.total, scorePct: a.scorePct, source: a.source || '', url: a.url || '',
    items: (Array.isArray(a.items) ? a.items : []).map(i => ({ key: i.key, sig: i.sig ?? null, value: i.value ?? null, type: i.type || '' })),
    ...(a._r ? { _r: 1 } : {})
  });
  // Gộp lượt vào kho lượt cũ: bỏ trùng theo id, giữ dấu _r (đã có trên Supabase), mới nhất trước, tối đa 10000 - 500.
  function mergeArchive(archive, incoming, { remote = false } = {}) {
    const map = new Map((Array.isArray(archive) ? archive : []).filter(a => a?.id).map(a => [a.id, a]));
    for (const a of Array.isArray(incoming) ? incoming : []) {
      if (!a?.id || isPoisonedAttempt(a)) continue;
      const prev = map.get(a.id);
      const slim = slimAttempt(a);
      if (remote || prev?._r) slim._r = 1;
      map.set(a.id, slim);
    }
    return [...map.values()].sort(byNewest).slice(0, ATTEMPT_TOTAL_CAP - ATTEMPT_ACTIVE_CAP);
  }
  // Tách danh sách lượt: 500 mới nhất giữ lại, phần dư chuyển vào kho lượt cũ.
  function splitAttempts(list) {
    const sorted = (Array.isArray(list) ? list : []).filter(a => a?.id).sort(byNewest);
    return { active: sorted.slice(0, ATTEMPT_ACTIVE_CAP), overflow: sorted.slice(ATTEMPT_ACTIVE_CAP) };
  }
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const isPoisonedAttempt = a => {
    const fn = root.QuizVerifier?.isLegacyPoisonedBanner80Attempt;
    if (typeof fn === 'function') return fn(a);
    if (!a || typeof a !== 'object') return false;
    if (Number(a.scoreParserVersion) >= 2) return false;
    if (Number(a.scorePct) !== 80 || a.source !== 'percent') return false;
    return String(a.topicKey || '').toLowerCase().startsWith('learning2ne1.com:');
  };

  // ---------- TOTP 30 giây chuẩn RFC 6238 (kiểu Google Authenticator) ----------
  const subtle = () => (root.crypto || (typeof require !== 'undefined' ? require('node:crypto').webcrypto : null))?.subtle;
  const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  function toBase32(bytes) {
    let bits = 0, val = 0, out = '';
    for (const b of bytes) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) { out += BASE32[(val >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits > 0) out += BASE32[(val << (5 - bits)) & 31];
    return out;
  }

  async function totpSecretBytes(groupCode) {
    const data = new TextEncoder().encode('qm-totp-v1:' + String(groupCode || '').trim());
    const digest = await subtle().digest('SHA-256', data);
    return new Uint8Array(digest).slice(0, 20); // 160-bit chuẩn RFC 6238 SHA-1
  }

  async function totpAt(secretBytes, counter) {
    const msg = new Uint8Array(8);
    let c = BigInt(counter);
    for (let i = 7; i >= 0; i--) { msg[i] = Number(c & 0xffn); c >>= 8n; }
    const key = await subtle().importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const mac = new Uint8Array(await subtle().sign('HMAC', key, msg));
    const offset = mac[19] & 0x0f;
    const bin = ((mac[offset] & 0x7f) << 24) | ((mac[offset + 1] & 0xff) << 16) | ((mac[offset + 2] & 0xff) << 8) | (mac[offset + 3] & 0xff);
    return String(bin % 1000000).padStart(6, '0');
  }

  async function generateTotp(groupCode, nowMs = Date.now(), stepSec = TOTP_STEP_SEC) {
    if (!GROUP_RE.test(groupCode || '')) return null;
    const secret = await totpSecretBytes(groupCode);
    const step = Math.floor(nowMs / (stepSec * 1000));
    const code = await totpAt(secret, step);
    const expiresAt = (step + 1) * stepSec * 1000;
    const remainingSec = Math.max(1, Math.ceil((expiresAt - nowMs) / 1000));
    return { code, formatted: code.slice(0, 3) + ' ' + code.slice(3), step, stepSec, remainingSec, expiresAt, secretHex: toHex(secret), secretBase32: toBase32(secret) };
  }

  async function otpauthUri(groupCode, label = 'KhoNhom') {
    const info = await generateTotp(groupCode);
    if (!info) return '';
    return `otpauth://totp/QuizMaster:${encodeURIComponent(label)}?secret=${info.secretBase32}&issuer=QuizMaster&algorithm=SHA1&digits=6&period=${TOTP_STEP_SEC}`;
  }

  function mergeAnswer(local, remote) {
    if (!remote) return local;
    if (!local) return remote;
    const lr = local.rev || 0, rr = remote.rev || 0;
    if (lr !== rr) return rr > lr ? remote : local;
    const lWrong = !local.locked && local.verify?.verdict === 'proven_wrong';
    const rWrong = !remote.locked && remote.verify?.verdict === 'proven_wrong';
    if (lWrong !== rWrong && same(local.value, remote.value)) return lWrong ? local : remote;
    if (!!local.locked !== !!remote.locked) return local.locked ? local : remote;
    return stamp(remote) > stamp(local) ? remote : local;
  }

  function nextDraft(old, draft) {
    const rev = (old?.rev || 0) + 1;
    return draft ? { ...draft, rev } : { deleted: true, rev, at: new Date().toISOString() };
  }

  function nextDeleted(map, keys, deleted) {
    const out = { ...map }, at = new Date().toISOString();
    for (const k of keys) out[k] = { deleted: !!deleted, drev: (map[k]?.drev || 0) + 1, at };
    return out;
  }

  function validate(s) {
    if (!s?.enabled) return 'Chưa bật đồng bộ nhóm.';
    if (!URL_RE.test(s.url || '')) return 'Project URL phải dạng https://xxxx.supabase.co';
    if (!s.anonKey) return 'Chưa nhập anon key.';
    if (!GROUP_RE.test(s.group || '')) return 'Mã nhóm gồm 8-64 ký tự chữ không dấu, số, "-" hoặc "_".';
    return '';
  }

  function headers(s, extra = {}) {
    return { apikey: s.anonKey, ...(s.anonKey.startsWith('eyJ') ? { authorization: `Bearer ${s.anonKey}` } : {}), 'x-group-code': s.group, 'content-type': 'application/json', ...extra };
  }
  const base = s => s.url.replace(/\/$/, '') + '/rest/v1/kho_items';
  const rpcUrl = (s, fn) => s.url.replace(/\/$/, '') + '/rest/v1/rpc/' + fn;

  // Đăng ký TOTP trên máy chủ (nếu bảng kho_groups đã cài) + phát khe mời tạm thời 40s trên kho_items (chạy ngay không cần SQL mới).
  async function publishInvite(s, nowMs = Date.now(), prevCode = '', f = root.fetch.bind(root)) {
    if (!URL_RE.test(s?.url || '') || !s?.anonKey || !GROUP_RE.test(s?.group || '')) return null;
    const info = await generateTotp(s.group, nowMs);
    if (!info) return null;
    // 1) Thử đăng ký khóa TOTP cố định lên RPC (cho phép xác thực ngay cả khi Chủ Kho đóng trình duyệt).
    f(rpcUrl(s, 'kho_register_totp'), { method: 'POST', headers: headers(s), body: JSON.stringify({ p_secret_hex: info.secretHex }) }).catch(() => {});
    // 2) Thu hồi khe mã cũ nếu vừa bước sang chu kỳ 40s mới.
    if (prevCode && prevCode !== info.code && TOTP_RE.test(prevCode)) {
      const oldSlot = { ...s, group: 'totp-inv-' + prevCode };
      f(base(oldSlot) + '?on_conflict=group_code,key', {
        method: 'POST',
        headers: headers(oldSlot, { prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify([{ group_code: oldSlot.group, key: INVITE_KEY, q: { expired: true, expiresAt: 0 } }])
      }).catch(() => {});
    }
    // 3) Ghi khe mời 40s hiện tại vào kho_items (tương thích 100% với bảng kho_items sẵn có).
    const slot = { ...s, group: 'totp-inv-' + info.code };
    await f(base(slot) + '?on_conflict=group_code,key', {
      method: 'POST',
      headers: headers(slot, { prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify([{ group_code: slot.group, key: INVITE_KEY, q: { targetGroup: s.group, expiresAt: info.expiresAt, step: info.step } }])
    }).catch(() => {});
    return info;
  }

  // Đổi mã mời 6 số (40s) hoặc mã nhóm dạng số thành khóa kết nối nhóm.
  async function redeemInvite(s, rawInput, nowMs = Date.now(), f = root.fetch.bind(root)) {
    if (!URL_RE.test(s?.url || '') || !s?.anonKey) throw new Error('Thiếu cấu hình máy chủ Supabase.');
    const trimmed = String(rawInput || '').trim();
    const compact = trimmed.replace(/\s+/g, '');
    if (TOTP_RE.test(compact)) {
      // 1) Kiểm tra khe mời 40s trên bảng kho_items trước (đảm bảo đúng hạn 40s ngay cả khi Supabase chưa chạy SQL mới).
      const slot = { ...s, group: 'totp-inv-' + compact };
      const res = await f(base(slot) + `?select=q,updated_at&key=eq.${INVITE_KEY}&limit=1`, { headers: headers(slot) });
      if (!res.ok) await fail(res);
      const rows = await res.json();
      const q = rows?.[0]?.q;
      if (q) {
        if (q.expired || !GROUP_RE.test(q.targetGroup || '')) {
          throw new Error(`Mã mời 6 số đã hết hạn (${TOTP_STEP_SEC} giây) hoặc không hợp lệ. Hãy nhập mã mới nhất hoặc quét lại QR.`);
        }
        if (nowMs > Number(q.expiresAt || 0) + 5000) {
          throw new Error(`Mã mời này đã hết hạn (quá ${TOTP_STEP_SEC} giây). Hãy nhập mã 6 số mới nhất trên màn hình Chủ Kho.`);
        }
        return { group: q.targetGroup, mode: 'totp-slot' };
      }
      // 2) Dự phòng: xác thực toán học qua hàm RPC trên Supabase (khi Chủ Kho đã đóng trình duyệt).
      try {
        const rpcRes = await f(rpcUrl(s, 'kho_redeem_totp'), {
          method: 'POST',
          headers: headers({ ...s, group: 'redeem-totp' }),
          body: JSON.stringify({ p_code: compact })
        });
        if (rpcRes.ok) {
          const groupFromRpc = await rpcRes.json();
          if (typeof groupFromRpc === 'string' && GROUP_RE.test(groupFromRpc)) {
            return { group: groupFromRpc, mode: 'totp-rpc' };
          }
        }
      } catch {}
      throw new Error(`Mã mời 6 số không đúng hoặc đã hết hạn (${TOTP_STEP_SEC} giây).`);
    }
    if (GROUP_RE.test(compact)) {
      return { group: compact, mode: 'direct' };
    }
    throw new Error(`Nhập mã mời 6 chữ số (${TOTP_STEP_SEC}s) hoặc mã nhóm dạng số (8-64 chữ số).`);
  }

  async function fail(res) {
    const body = await res.json().catch(() => ({}));
    const msg = body.message || res.statusText || '';
    if (res.status === 404 || /kho_items|schema cache|does not exist/i.test(msg) || ['42P01', 'PGRST205'].includes(body.code)) throw new Error('Chưa có bảng kho_items. Chạy file SQL thiết lập trong Supabase (SQL Editor).');
    if (res.status === 401 || res.status === 403 || body.code === '42501' || /row-level security|policy/i.test(msg)) throw new Error('Supabase từ chối (RLS): kiểm tra anon key, mã nhóm và đã chạy đủ SQL thiết lập.');
    if (/Invalid API key/i.test(msg)) throw new Error('Anon key không đúng.');
    throw new Error(`Supabase ${res.status}: ${msg}`);
  }

  async function pull(s, since, f) {
    const rows = [];
    for (let offset = 0; ; offset += PAGE) {
      const q = `?select=key,q,a,s,updated_at&order=updated_at.asc,key.asc&limit=${PAGE}&offset=${offset}` + (since ? `&updated_at=gte.${encodeURIComponent(since)}` : '');
      const res = await f(base(s) + q, { headers: headers(s) });
      if (!res.ok) await fail(res);
      const page = await res.json();
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    return rows;
  }

  async function push(s, rows, f) {
    const groups = new Map();
    for (const r of rows) {
      const cols = ['a', 's'].filter(c => r[c] != null).join('');
      (groups.get(cols) || groups.set(cols, []).get(cols)).push({ group_code: s.group, key: r.key, q: r.q, ...(r.a != null ? { a: r.a } : {}), ...(r.s != null ? { s: r.s } : {}) });
    }
    for (const list of groups.values()) {
      for (let i = 0; i < list.length; i += CHUNK) {
        const res = await f(base(s) + '?on_conflict=group_code,key', { method: 'POST', headers: headers(s, { prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(list.slice(i, i + CHUNK)) });
        if (!res.ok) await fail(res);
      }
    }
  }

  async function count(s, f) {
    try {
      const res = await f(base(s) + '?select=key&key=not.in.(__probe__,__bits__,__docs__,__invite__,__attempts__,__meta__)&key=not.like.*attarch*&limit=1', { headers: headers(s, { prefer: 'count=exact' }) });
      const m = res.ok && res.headers?.get?.('content-range')?.match(/\/(\d+)$/);
      return m ? Number(m[1]) : null;
    } catch { return null; }
  }

  // ---------- (v3.0.0) Team Collaboration Metadata, Role & Freeze ----------
  function emptyMeta() {
    return { frozen: false, frozenBy: '', frozenAt: null, frozenRev: 0, assignments: {}, comments: {}, votes: {}, activity: [] };
  }

  function hasMetaContent(m) {
    if (!m || typeof m !== 'object') return false;
    return Boolean(
      m.frozen ||
      m.frozenRev ||
      m.frozenBy ||
      m.frozenAt ||
      (m.assignments && Object.keys(m.assignments).length) ||
      (m.comments && Object.keys(m.comments).length) ||
      (m.votes && Object.keys(m.votes).length) ||
      (Array.isArray(m.activity) && m.activity.length)
    );
  }

  function mergeMeta(localMeta, remoteMeta) {
    const l = { ...emptyMeta(), ...(localMeta || {}) };
    const r = { ...emptyMeta(), ...(remoteMeta || {}) };
    const lRev = Number(l.frozenRev || 0), rRev = Number(r.frozenRev || 0);
    const useRemoteFreeze = rRev !== lRev
      ? rRev > lRev
      : (Date.parse(r.frozenAt || '') || 0) > (Date.parse(l.frozenAt || '') || 0);
    const frozenSrc = useRemoteFreeze ? r : l;

    // Assignments: per question key, latest timestamp wins.
    const assignments = { ...(l.assignments || {}) };
    for (const [k, rv] of Object.entries(r.assignments || {})) {
      const lv = assignments[k];
      if (!lv || (Date.parse(rv?.at || '') || 0) >= (Date.parse(lv?.at || '') || 0)) {
        assignments[k] = rv;
      }
    }

    // Comments: per question key, deduplicated union sorted chronologically (cap 50).
    const comments = {};
    const commentKeys = new Set([...Object.keys(l.comments || {}), ...Object.keys(r.comments || {})]);
    for (const k of commentKeys) {
      const seen = new Map();
      for (const c of [...(l.comments?.[k] || []), ...(r.comments?.[k] || [])]) {
        if (!c || typeof c !== 'object') continue;
        const cid = c.id || `${c.by || ''}|${c.at || ''}|${c.text || ''}`;
        if (!seen.has(cid)) seen.set(cid, c);
      }
      const mergedList = [...seen.values()].sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))).slice(-50);
      if (mergedList.length) comments[k] = mergedList;
    }

    // Votes: per question key per member, latest timestamp wins.
    const votes = {};
    const voteKeys = new Set([...Object.keys(l.votes || {}), ...Object.keys(r.votes || {})]);
    for (const k of voteKeys) {
      const map = { ...(l.votes?.[k] || {}) };
      for (const [member, rv] of Object.entries(r.votes?.[k] || {})) {
        const lv = map[member];
        if (!lv || (Date.parse(rv?.at || '') || 0) >= (Date.parse(lv?.at || '') || 0)) {
          map[member] = rv;
        }
      }
      if (Object.keys(map).length) votes[k] = map;
    }

    // Activity: deduplicated union sorted newest first (cap 100).
    const actMap = new Map();
    for (const ev of [...(l.activity || []), ...(r.activity || [])]) {
      if (!ev || typeof ev !== 'object') continue;
      const eid = ev.id || `${ev.by || ''}|${ev.action || ''}|${ev.key || ''}|${ev.at || ''}`;
      if (!actMap.has(eid)) actMap.set(eid, ev);
    }
    const activity = [...actMap.values()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 100);

    return {
      frozen: Boolean(frozenSrc.frozen),
      frozenBy: String(frozenSrc.frozenBy || ''),
      frozenAt: frozenSrc.frozenAt || null,
      frozenRev: Number(frozenSrc.frozenRev || 0),
      assignments,
      comments,
      votes,
      activity
    };
  }

  function canEdit(settings, meta) {
    if (settings?.role === 'viewer') return false;
    if (meta?.frozen && settings?.role !== 'owner') return false;
    return true;
  }

  function createReadOnlyShareUrl(baseUrl, settings) {
    const rawBase = String(baseUrl || '').trim();
    if (!rawBase) throw new Error('Thiếu địa chỉ trang chia sẻ.');
    const group = String(settings?.group || '').trim();
    if (!GROUP_RE.test(group)) throw new Error('Mã nhóm không hợp lệ để tạo liên kết chỉ xem.');
    const cleanBase = rawBase.split('#')[0];
    const params = [`join=${encodeURIComponent(group)}`, 'role=viewer'];
    if (settings?.label) params.push(`label=${encodeURIComponent(String(settings.label).trim())}`);
    return `${cleanBase}#${params.join('&')}`;
  }

  function parseShareParams(hashOrUrl) {
    const s = String(hashOrUrl || '');
    const hashPart = s.includes('#') ? s.slice(s.indexOf('#') + 1) : s.replace(/^#/, '');
    const out = { join: '', role: 'member', readonly: false, label: '' };
    for (const pair of hashPart.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const k = eq >= 0 ? pair.slice(0, eq) : pair;
      const v = eq >= 0 ? decodeURIComponent(pair.slice(eq + 1)) : '';
      if (k === 'join') out.join = v;
      else if (k === 'role') out.role = v || 'member';
      else if (k === 'label') out.label = v;
    }
    out.readonly = out.role === 'viewer';
    return out;
  }

  // ---------- (v3.0.0) Delta Patch Export & Apply (.qmpatch.json) ----------
  function exportDeltaPatch(sinceIso, state = {}) {
    const sinceMs = sinceIso ? (Date.parse(sinceIso) || 0) : 0;
    const raw = state?.raw || {};
    const bank = state?.bank || {};
    const allQ = Q ? Q.splitBanks(bank, raw).all : [...Object.values(raw), ...Object.values(bank)];
    const questions = [];
    for (const q of allQ) {
      const ts = Date.parse(q.updatedAt || q.createdAt || q.capturedAt || '') || 0;
      if (!sinceMs || ts >= sinceMs) {
        const outQ = Q ? Q.toRaw(q) : JSON.parse(JSON.stringify(q));
        if (q.updatedAt) outQ.updatedAt = q.updatedAt;
        questions.push(outQ);
      }
    }

    const answers = {};
    for (const [k, a] of Object.entries(state?.answers || {})) {
      const ts = Date.parse(a?.lockedAt || a?.at || '') || 0;
      if (!sinceMs || ts >= sinceMs) answers[k] = JSON.parse(JSON.stringify(a));
    }

    const deleted = {};
    for (const [k, d] of Object.entries(state?.deleted || {})) {
      const ts = Date.parse(d?.at || '') || 0;
      if (!sinceMs || ts >= sinceMs) deleted[k] = JSON.parse(JSON.stringify(d));
    }

    const docs = (state?.docs || []).filter(d => {
      const ts = Date.parse(d?.updatedAt || d?.at || '') || 0;
      return !sinceMs || ts >= sinceMs;
    }).map(d => JSON.parse(JSON.stringify(d)));

    const attempts = (state?.attempts || []).filter(a => {
      const ts = Date.parse(a?.at || '') || 0;
      return !sinceMs || ts >= sinceMs;
    }).map(a => JSON.parse(JSON.stringify(a)));

    return {
      format: 'quizmaster-delta-patch',
      version: 1,
      since: sinceIso || null,
      exportedAt: new Date().toISOString(),
      group: String(state?.group || ''),
      questions,
      answers,
      deleted,
      bits: JSON.parse(JSON.stringify(state?.bits || {})),
      docs,
      attempts,
      meta: hasMetaContent(state?.meta) ? JSON.parse(JSON.stringify(state.meta)) : null
    };
  }

  function applyDeltaPatch(rawPatch, state = {}) {
    const patch = typeof rawPatch === 'string' ? JSON.parse(rawPatch) : rawPatch;
    if (!patch || patch.format !== 'quizmaster-delta-patch') {
      throw new Error('Tệp bản vá không hợp lệ (không đúng định dạng quizmaster-delta-patch).');
    }
    const next = {
      raw: JSON.parse(JSON.stringify(state?.raw || {})),
      bank: JSON.parse(JSON.stringify(state?.bank || {})),
      answers: JSON.parse(JSON.stringify(state?.answers || {})),
      deleted: JSON.parse(JSON.stringify(state?.deleted || {})),
      bits: JSON.parse(JSON.stringify(state?.bits || {})),
      docs: JSON.parse(JSON.stringify(state?.docs || [])),
      attempts: JSON.parse(JSON.stringify(state?.attempts || [])),
      meta: state?.meta ? JSON.parse(JSON.stringify(state.meta)) : null
    };

    let added = 0, updated = 0, skipped = 0;
    const details = { questions: { added: 0, updated: 0, skipped: 0 }, answers: { added: 0, updated: 0, skipped: 0 }, deleted: { added: 0, updated: 0, skipped: 0 }, bits: { added: 0, skipped: 0 }, docs: { added: 0, updated: 0, skipped: 0 }, attempts: { added: 0, skipped: 0 } };

    // 1) Questions
    for (const incoming of (patch.questions || [])) {
      if (!incoming || !incoming.question) { skipped++; details.questions.skipped++; continue; }
      const item = Q ? Q.toRaw(incoming) : incoming;
      const key = Q ? Q.keyOf(item) : String(item.questionId || item.question);
      const existing = next.raw[key] || next.bank[key];
      if (!existing) {
        if (Q) next.raw = Q.rawBankFrom(next.raw, [item]);
        else next.raw[key] = item;
        added++;
        details.questions.added++;
      } else {
        const beforeSnap = JSON.stringify(next.raw[key] || existing);
        const merged = Q ? Q.rawBankFrom({ [key]: next.raw[key] || existing }, [item])[key] : { ...existing, ...item };
        const incomingTs = Date.parse(item.updatedAt || item.createdAt || '') || 0;
        const existingTs = Date.parse(existing.updatedAt || existing.createdAt || '') || 0;
        const comparableBefore = JSON.stringify({ ...JSON.parse(beforeSnap), updatedAt: '' });
        const comparableAfter = JSON.stringify({ ...merged, updatedAt: '' });
        if (comparableAfter !== comparableBefore && (!existingTs || !incomingTs || incomingTs >= existingTs)) {
          next.raw[key] = merged;
          updated++;
          details.questions.updated++;
        } else {
          skipped++;
          details.questions.skipped++;
        }
      }
    }

    // 2) Answers (revision-aware via mergeAnswer)
    for (const [k, incoming] of Object.entries(patch.answers || {})) {
      const local = next.answers[k];
      const winner = mergeAnswer(local, incoming);
      if (!local && winner) {
        next.answers[k] = winner;
        added++;
        details.answers.added++;
      } else if (winner && !same(local, winner)) {
        next.answers[k] = winner;
        updated++;
        details.answers.updated++;
      } else {
        skipped++;
        details.answers.skipped++;
      }
    }

    // 3) Deleted flags (higher drev wins)
    for (const [k, del] of Object.entries(patch.deleted || {})) {
      const local = next.deleted[k];
      if ((del?.drev || 0) > (local?.drev || 0)) {
        next.deleted[k] = del;
        if (local) { updated++; details.deleted.updated++; }
        else { added++; details.deleted.added++; }
      } else {
        skipped++;
        details.deleted.skipped++;
      }
    }

    // 4) Topic names (fill missing without clobbering existing)
    for (const [k, name] of Object.entries(patch.bits || {})) {
      if (name && !next.bits[k]) {
        next.bits[k] = name;
        added++;
        details.bits.added++;
      } else {
        skipped++;
        details.bits.skipped++;
      }
    }

    // 5) Docs
    const docMap = new Map(next.docs.filter(d => d?.id).map(d => [d.id, d]));
    for (const doc of (patch.docs || [])) {
      if (!doc?.id) continue;
      const cur = docMap.get(doc.id);
      if (!cur) {
        docMap.set(doc.id, doc);
        added++;
        details.docs.added++;
      } else if ((doc.rev || 0) > (cur.rev || 0)) {
        docMap.set(doc.id, doc);
        updated++;
        details.docs.updated++;
      } else {
        skipped++;
        details.docs.skipped++;
      }
    }
    next.docs = [...docMap.values()];

    // 6) Attempts
    const attIds = new Set(next.attempts.map(a => a?.id).filter(Boolean));
    for (const att of (patch.attempts || [])) {
      if (!att?.id) continue;
      if (!attIds.has(att.id)) {
        attIds.add(att.id);
        next.attempts.push(att);
        added++;
        details.attempts.added++;
      } else {
        skipped++;
        details.attempts.skipped++;
      }
    }

    // 7) Team Collab Metadata
    if (hasMetaContent(patch.meta)) {
      const mergedMeta = mergeMeta(next.meta, patch.meta);
      if (!same(next.meta, mergedMeta)) {
        next.meta = mergedMeta;
        updated++;
      } else {
        skipped++;
      }
    }

    return { state: next, added, updated, skipped, details };
  }

  function rowOf(q, answers, deleted = {}) {
    const key = Q.keyOf(q), raw = Q.toRaw(q), del = deleted[key];
    for (const k of ['answer', 'answerStatus', 'collectionKind']) delete raw[k];
    if (del?.drev) { raw.deleted = !!del.deleted; raw.drev = del.drev; }
    const a = answers[key];
    return { key, q: raw, a: a && a.by !== 'server' ? a : null, s: Q.answerValueOf(q) || null };
  }
  const rowHash = r => hash(JSON.stringify([r.q, r.a, r.s]));

  async function run(settings, store, f = root.fetch.bind(root)) {
    const problem = validate(settings);
    if (problem) throw new Error(problem);
    let state = { since: null, pushed: {}, ...(await store.getState()) };
    const scope = settings.url.replace(/\/$/, '') + '|' + settings.group;
    if (state.scope !== scope) state = { since: null, pushed: {}, scope };
    const pulled = await pull(settings, state.since, f);
    const testLane = isTestGroup(settings.group);
    const inLane = key => isTestKey(key) === testLane;   // nhóm thật chỉ nhận câu thật, nhóm "-test" chỉ nhận câu của Trang test
    const remote = pulled.filter(r => !r.key.startsWith('__') && inLane(r.key));
    const remoteBitsRow = pulled.find(r => r.key === BITS_KEY);
    const remoteDocsRow = pulled.find(r => r.key === DOCS_KEY);
    const remoteAttemptsRow = pulled.find(r => r.key === ATTEMPTS_KEY);
    const remoteMetaRow = pulled.find(r => r.key === META_KEY);
    const remoteMap = new Map(remote.map(r => [r.key, r]));
    const remoteArch = pulled.filter(r => r.key.startsWith(ARCH_PREFIX)).flatMap(r => (Array.isArray(r.q?.attempts) ? r.q.attempts : []));
    if (remoteArch.length && typeof store.applyArchive === 'function') await store.applyArchive(remoteArch, { remote: true });

    // 1) Kéo về: câu mới, đáp án thắng theo rev, chủ đề, giáo trình, lượt chấm điểm %, metadata nhóm.
    const before = await store.read();
    const known = new Map();
    for (const q of Q.splitBanks(before.bank, before.raw).all) { known.set(Q.keyOf(q), q); (q.mergedKeys || []).forEach(k => known.set(k, q)); }
    const newRaw = [], newAnswers = {}, newDeleted = {}, newBits = {}, newDocs = [], newAttempts = [];
    before.deleted = before.deleted || {}; before.bits = before.bits || {}; before.docs = before.docs || []; before.attempts = before.attempts || [];
    const remoteMeta = remoteMetaRow?.q?.meta || null;
    const mergedBeforeMeta = (hasMetaContent(before.meta) || hasMetaContent(remoteMeta)) ? mergeMeta(before.meta, remoteMeta) : null;
    const metaChanged = Boolean(remoteMeta && !same(before.meta || null, mergedBeforeMeta));
    const localAttIds = new Set((before.attempts || []).map(a => a?.id).filter(Boolean));
    const remoteAttemptsList = remoteAttemptsRow?.q?.attempts || [];
    for (const att of remoteAttemptsList) {
      if (att?.id && !isPoisonedAttempt(att) && !localAttIds.has(att.id)) newAttempts.push(att);
    }
    const localDocMap = new Map((before.docs || []).map(d => [d.id, d]));
    const remoteDocsList = remoteDocsRow?.q?.docs || [];
    for (const doc of remoteDocsList) {
      if (doc?.id && (!localDocMap.has(doc.id) || (doc.rev || 0) > (localDocMap.get(doc.id)?.rev || 0))) {
        newDocs.push(doc);
      }
    }
    const remoteBits = remoteBitsRow?.q?.bits || {};
    for (const [k, v] of Object.entries(remoteBits)) if (v && !before.bits[k]) newBits[k] = v;
    for (const r of remote) {
      const localQ = known.get(r.key), la = before.answers[r.key];
      const { deleted: rDel, drev: rRev = 0, ...rq } = r.q || {};
      if (!localQ && r.q) newRaw.push(rq);
      if (rRev > (before.deleted[r.key]?.drev || 0)) newDeleted[r.key] = { deleted: !!rDel, drev: rRev, at: r.updated_at };
      const merged = mergeAnswer(la, r.a || undefined);
      if (merged && merged !== la) newAnswers[r.key] = merged;
      if (r.s && !merged && !(localQ && Q.answerValueOf(localQ))) newAnswers[r.key] = { value: r.s, by: 'server', locked: true, rev: 0, at: r.updated_at };
    }
    if (newRaw.length || Object.keys(newAnswers).length || Object.keys(newDeleted).length || Object.keys(newBits).length || newDocs.length || newAttempts.length || metaChanged) {
      await store.apply({ newRaw, newAnswers, newDeleted, newBits, newDocs, newAttempts, ...(metaChanged ? { newMeta: mergedBeforeMeta } : {}) });
    }

    // 2) Đẩy lên: chỉ dòng đã đổi kể từ lần đồng bộ trước (bỏ qua nếu viewer hoặc Kho đang đóng băng với thành viên).
    const after = await store.read();
    const effectiveMeta = (hasMetaContent(after.meta) || hasMetaContent(remoteMeta)) ? mergeMeta(after.meta, remoteMeta) : null;
    const editable = canEdit(settings, effectiveMeta);
    const pushed = { ...state.pushed }, out = [], testOut = [];
    const mine = Q.splitBanks(after.bank, after.raw).all;
    const rows = [];
    let bitsHash = state.bitsHash, bitsNeeded = false;
    let docsHash = state.docsHash, docsNeeded = false;
    let attemptsHash = state.attemptsHash, attemptsNeeded = false, archPushedIds = [];
    let metaHash = state.metaHash, metaNeeded = false;

    if (editable) {
      for (const q of mine) {
        const row = rowOf(q, after.answers, after.deleted || {}), h = rowHash(row);
        if (!inLane(row.key)) {
          // Câu Trang test đi sang nhóm riêng "-test"; không đẩy vào nhóm thật.
          if (!testLane && isTestKey(row.key) && pushed[row.key] !== h) testOut.push({ row, h });
          continue;
        }
        if (pushed[row.key] === h) continue;
        const rm = remoteMap.get(row.key);
        if (rm && !(row.a && !same(rm.a, row.a)) && !(row.s && !same(rm.s, row.s)) && !((row.q.drev || 0) > (rm.q?.drev || 0))) { pushed[row.key] = h; continue; }
        out.push({ row, h });
      }
      const myBits = { ...before.bits, ...remoteBits, ...newBits };
      bitsHash = hash(JSON.stringify(myBits));
      bitsNeeded = state.bitsHash !== bitsHash && Object.entries(myBits).some(([k, v]) => v && remoteBits[k] !== v);
      rows.push(...out.map(o => o.row));
      if (bitsNeeded) rows.push({ key: BITS_KEY, q: { bits: myBits }, a: null, s: null });

      // Đẩy tài liệu giáo trình khi có bản mới hơn nhóm
      const mergedDocsMap = new Map();
      for (const d of [...remoteDocsList, ...(after.docs || [])]) {
        if (d?.id && (!mergedDocsMap.has(d.id) || (d.rev || 0) >= (mergedDocsMap.get(d.id)?.rev || 0))) mergedDocsMap.set(d.id, d);
      }
      const myDocs = [...mergedDocsMap.values()];
      docsHash = hash(JSON.stringify(myDocs));
      docsNeeded = myDocs.length > 0 && state.docsHash !== docsHash && !same(myDocs, remoteDocsList);
      if (docsNeeded) rows.push({ key: DOCS_KEY, q: { docs: myDocs }, a: null, s: null });

      // Đẩy danh sách lượt nộp điểm % để cả nhóm cùng giải hệ phương trình suy luận Đúng/Sai
      const mergedAttMap = new Map();
      for (const a of [...remoteAttemptsList, ...(after.attempts || [])]) {
        if (a?.id && !isPoisonedAttempt(a)) mergedAttMap.set(a.id, a);
      }
      const { active: myAttempts, overflow: attOverflow } = splitAttempts([...mergedAttMap.values()]);
      if (attOverflow.length && typeof store.applyArchive === 'function') await store.applyArchive(attOverflow);
      // Lượt cũ chưa có trên Supabase: đẩy thành các khối bất biến tối đa 250 lượt.
      if (typeof store.readArchive === 'function') {
        const pending = (await store.readArchive()).filter(a => a?.id && !a._r).sort(byNewest);
        // Chỉ đẩy khi đủ khối 250 lượt: mỗi lượt nộp đẩy một khối lẻ sẽ sinh hàng nghìn dòng nhỏ trên Supabase (đã gặp 1349 dòng). Phần lẻ ở lại máy, lần sau gộp tiếp.
        const full = Math.floor(pending.length / ARCH_CHUNK) * ARCH_CHUNK;
        for (let i = 0; i < full; i += ARCH_CHUNK) {
          const chunk = pending.slice(i, i + ARCH_CHUNK).map(({ _r, ...a }) => a);
          rows.push({ key: ARCH_PREFIX + hash(chunk.map(a => a.id).join('|')), q: { attempts: chunk }, a: null, s: null });
        }
        if (full) archPushedIds = pending.slice(0, full).map(a => a.id);
      }
      attemptsHash = hash(JSON.stringify(myAttempts));
      attemptsNeeded = (myAttempts.length > 0 || remoteAttemptsList.length > 0) && state.attemptsHash !== attemptsHash && !same(myAttempts, remoteAttemptsList);
      if (attemptsNeeded) rows.push({ key: ATTEMPTS_KEY, q: { attempts: myAttempts }, a: null, s: null });

      // Đẩy metadata cộng tác nhóm (__meta__) khi có thay đổi
      if (hasMetaContent(effectiveMeta)) {
        metaHash = hash(JSON.stringify(effectiveMeta));
        metaNeeded = state.metaHash !== metaHash && !same(effectiveMeta, remoteMeta);
        if (metaNeeded) rows.push({ key: META_KEY, q: { meta: effectiveMeta }, a: null, s: null });
      }

      if (rows.length) await push(settings, rows, f);
      if (archPushedIds.length && typeof store.markArchivePushed === 'function') await store.markArchivePushed(archPushedIds);
      out.forEach(o => { pushed[o.row.key] = o.h; });
      const tg = testGroupOf(settings.group);
      if (tg && testOut.length) {
        const existingTest = await pull({ ...settings, group: tg }, null, f).catch(() => []);
        const rtMap = new Map(existingTest.map(r => [r.key, r]));
        const mergedTestRows = testOut.map(({ row }) => {
          const rt = rtMap.get(row.key);
          if (!rt) return row;
          const mergedA = mergeAnswer(row.a || undefined, rt.a || undefined) || null;
          const rtDrev = rt.q?.drev || 0, rowDrev = row.q?.drev || 0;
          const mergedQ = rtDrev > rowDrev
            ? { ...row.q, deleted: !!rt.q.deleted, drev: rtDrev }
            : row.q;
          return { key: row.key, q: mergedQ, a: mergedA, s: row.s || rt.s || null };
        });
        await push({ ...settings, group: tg }, mergedTestRows, f);
        testOut.forEach(o => { pushed[o.row.key] = o.h; });
      }
    }

    const allRemote = pulled;
    const since = allRemote.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), state.since || '') || null;
    const result = { at: new Date().toISOString(), pulled: remote.length, newQuestions: newRaw.length, newAnswers: Object.keys(newAnswers).length, pushed: out.length, local: mine.length, total: await count(settings, f), ...(editable ? {} : { readOnly: true }), ...(effectiveMeta?.frozen ? { frozen: true } : {}) };
    await store.setState({ since, pushed, docsHash: docsNeeded || remoteDocsRow ? docsHash : state.docsHash, attemptsHash: attemptsNeeded || remoteAttemptsRow ? attemptsHash : state.attemptsHash, metaHash: metaNeeded || remoteMetaRow ? metaHash : state.metaHash, scope, bitsHash: bitsNeeded || remoteBitsRow ? bitsHash : state.bitsHash, last: result, error: '' });
    return result;
  }

  async function check(settings, f = root.fetch.bind(root)) {
    const problem = validate(settings);
    if (problem) throw new Error(problem);
    await push(settings, [{ key: '__probe__', q: { probe: true }, a: null, s: null }], f);
    const res = await f(base(settings) + '?select=key&key=eq.__probe__', { headers: headers(settings) });
    if (!res.ok) await fail(res);
    if (!(await res.json()).length) throw new Error('Ghi được nhưng không đọc lại được: policy đọc chưa đúng (chạy lại SQL thiết lập).');
    return true;
  }

  // ---------- (#23) Supabase Realtime Phoenix v1 WebSocket Client ----------
  const REALTIME_HEARTBEAT_MS = 25000;

  function realtimeUrl(s) {
    return s.url.replace(/\/$/, '').replace(/^https:/i, 'wss:') +
      '/realtime/v1/websocket?apikey=' + encodeURIComponent(s.anonKey) + '&vsn=1.0.0';
  }

  function connectRealtime(settings, onEvent = () => {}, opts = {}) {
    const cfgToCheck = settings && settings.enabled === undefined ? { ...settings, enabled: true } : settings;
    const problem = validate(cfgToCheck);
    if (problem) {
      return {
        connected: false,
        status: 'disabled',
        reason: problem,
        topic: '',
        url: '',
        disconnect() {},
        reconnect() {},
        getState: () => ({ status: 'disabled', connected: false, attempts: 0, reason: problem })
      };
    }

    const WS = opts.WebSocket !== undefined ? opts.WebSocket : (typeof root.WebSocket === 'function' ? root.WebSocket : null);
    if (typeof WS !== 'function') {
      const reason = 'WebSocket không khả dụng trong môi trường hiện tại.';
      return {
        connected: false,
        status: 'unavailable',
        reason,
        topic: '',
        url: '',
        disconnect() {},
        reconnect() {},
        getState: () => ({ status: 'unavailable', connected: false, attempts: 0, reason })
      };
    }

    const setTimeoutImpl = opts.setTimeout || (typeof setTimeout === 'function' ? setTimeout : null);
    const clearTimeoutImpl = opts.clearTimeout || (typeof clearTimeout === 'function' ? clearTimeout : () => {});
    const setIntervalImpl = opts.setInterval || (typeof setInterval === 'function' ? setInterval : null);
    const clearIntervalImpl = opts.clearInterval || (typeof clearInterval === 'function' ? clearInterval : () => {});

    const wsUrl = realtimeUrl(cfgToCheck);
    const topic = `realtime:public:kho_items:${cfgToCheck.group}`;
    const heartbeatMs = Math.max(50, Number(opts.heartbeatMs ?? REALTIME_HEARTBEAT_MS));
    const baseDelayMs = Math.max(10, Number(opts.baseDelayMs ?? 1000));
    const maxDelayMs = Math.max(baseDelayMs, Number(opts.maxDelayMs ?? 30000));
    const maxAttempts = opts.maxAttempts ?? Infinity;
    const maxInitialFailures = opts.maxInitialFailures ?? 2;
    const useJitter = opts.jitter !== false;
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};

    let ws = null;
    let closed = false;
    let connected = false;
    let hasOpenedOnce = false;
    let status = 'connecting';
    let refCounter = 0;
    let attempts = 0;
    let heartbeatTimer = null;
    let heartbeatUsesTimeout = false;
    let reconnectTimer = null;
    let lastHeartbeatAt = null;
    let lastEventAt = null;

    const nextRef = () => String(++refCounter);

    function setStatus(nextStatus, detail) {
      status = nextStatus;
      try { onStatus(nextStatus, detail); } catch {}
    }

    function sendPacket(packet) {
      if (!ws) return false;
      const openState = typeof ws.OPEN === 'number' ? ws.OPEN : 1;
      if (typeof ws.readyState === 'number' && ws.readyState !== openState) return false;
      try {
        ws.send(JSON.stringify(packet));
        return true;
      } catch {
        return false;
      }
    }

    function stopHeartbeat() {
      if (heartbeatTimer !== null) {
        if (heartbeatUsesTimeout) clearTimeoutImpl(heartbeatTimer);
        else clearIntervalImpl(heartbeatTimer);
        heartbeatTimer = null;
      }
    }

    function startHeartbeat() {
      stopHeartbeat();
      const beat = () => {
        if (closed || !ws) return;
        sendPacket({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: nextRef() });
      };
      if (typeof setIntervalImpl === 'function') {
        heartbeatUsesTimeout = false;
        heartbeatTimer = setIntervalImpl(beat, heartbeatMs);
      } else if (typeof setTimeoutImpl === 'function') {
        heartbeatUsesTimeout = true;
        const scheduleNext = () => {
          heartbeatTimer = setTimeoutImpl(() => {
            beat();
            if (!closed && ws) scheduleNext();
          }, heartbeatMs);
        };
        scheduleNext();
      }
    }

    function clearReconnect() {
      if (reconnectTimer !== null) {
        clearTimeoutImpl(reconnectTimer);
        reconnectTimer = null;
      }
    }

    function scheduleReconnect() {
      if (closed || typeof setTimeoutImpl !== 'function') {
        setStatus('disconnected', { attempts });
        return;
      }
      if (!hasOpenedOnce && attempts >= maxInitialFailures) {
        setStatus('fallback', { attempts, reason: 'websocket_unavailable' });
        return;
      }
      if (attempts >= maxAttempts) {
        setStatus('disconnected', { attempts });
        return;
      }
      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempts));
      const delayMs = useJitter ? Math.round(expDelay * (0.85 + Math.random() * 0.3)) : expDelay;
      attempts++;
      setStatus('reconnecting', { attempt: attempts, delayMs });
      clearReconnect();
      reconnectTimer = setTimeoutImpl(() => {
        reconnectTimer = null;
        if (!closed) openSocket();
      }, delayMs);
    }

    function normalizeChange(msg) {
      const data = msg?.payload?.data || msg?.payload || {};
      const record = data.record || data.new || null;
      const oldRecord = data.old_record || data.old || null;
      const recGroup = record?.group_code || oldRecord?.group_code || '';
      if (recGroup && recGroup !== cfgToCheck.group) return null;
      return {
        type: String(data.type || data.eventType || msg.event || 'UPDATE').toUpperCase(),
        table: data.table || 'kho_items',
        schema: data.schema || 'public',
        record,
        oldRecord,
        key: record?.key || oldRecord?.key || null,
        commitTimestamp: data.commit_timestamp || new Date().toISOString(),
        raw: msg
      };
    }

    function openSocket() {
      if (closed) return;
      clearReconnect();
      stopHeartbeat();
      setStatus('connecting', { attempt: attempts });
      let socket;
      try {
        socket = new WS(wsUrl);
      } catch (err) {
        setStatus('error', err);
        scheduleReconnect();
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (closed || ws !== socket) return;
        hasOpenedOnce = true;
        attempts = 0;
        setStatus('joining');
        sendPacket({
          topic,
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { ack: false, self: false },
              presence: { key: '' },
              postgres_changes: [
                {
                  event: '*',
                  schema: 'public',
                  table: 'kho_items',
                  filter: `group_code=eq.${cfgToCheck.group}`
                }
              ]
            },
            ...(String(cfgToCheck.anonKey).startsWith('eyJ') ? { access_token: cfgToCheck.anonKey } : {})
          },
          ref: nextRef()
        });
        startHeartbeat();
      };

      socket.onmessage = ev => {
        if (closed || ws !== socket) return;
        let msg;
        try {
          msg = typeof ev?.data === 'string' ? JSON.parse(ev.data) : ev?.data;
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.event === 'phx_reply') {
          if (msg.topic === 'phoenix') {
            lastHeartbeatAt = new Date().toISOString();
            return;
          }
          if (msg.topic === topic) {
            if (msg.payload?.status === 'ok') {
              connected = true;
              setStatus('connected', msg.payload);
            } else if (msg.payload?.status === 'error') {
              connected = false;
              setStatus('error', msg.payload);
            }
          }
          return;
        }
        if (msg.event === 'postgres_changes' || ['INSERT', 'UPDATE', 'DELETE'].includes(msg.event)) {
          const change = normalizeChange(msg);
          if (change) {
            lastEventAt = new Date().toISOString();
            try { onEvent(change); } catch {}
          }
          return;
        }
        if (msg.event === 'system' && msg.payload?.status === 'ok') {
          connected = true;
          setStatus('connected', msg.payload);
        }
      };

      socket.onerror = err => {
        if (closed || ws !== socket) return;
        setStatus('error', err);
      };

      socket.onclose = () => {
        if (ws !== socket) return;
        stopHeartbeat();
        ws = null;
        connected = false;
        if (closed) {
          setStatus('closed');
        } else {
          scheduleReconnect();
        }
      };
    }

    function disconnect() {
      if (closed) return;
      closed = true;
      clearReconnect();
      stopHeartbeat();
      const active = ws;
      ws = null;
      connected = false;
      if (active) {
        try {
          const openState = typeof active.OPEN === 'number' ? active.OPEN : 1;
          if (typeof active.readyState !== 'number' || active.readyState === openState) {
            active.send(JSON.stringify({ topic, event: 'phx_leave', payload: {}, ref: nextRef() }));
          }
        } catch {}
        try { active.close(1000, 'disconnect'); } catch {}
      }
      setStatus('closed');
    }

    function reconnect() {
      const prev = ws;
      closed = false;
      hasOpenedOnce = false;
      attempts = 0;
      clearReconnect();
      stopHeartbeat();
      ws = null;
      connected = false;
      if (prev) {
        try { prev.close(1000, 'reconnect'); } catch {}
      }
      openSocket();
    }

    openSocket();

    return {
      get connected() { return connected; },
      get status() { return status; },
      topic,
      url: wsUrl,
      disconnect,
      reconnect,
      getState: () => ({ status, connected, attempts, lastHeartbeatAt, lastEventAt, topic, url: wsUrl })
    };
  }

  // ---------- (#30) Sync & Storage Health Check ----------
  async function healthCheck(settings, store = null, f = root.fetch?.bind(root)) {
    const warnings = [];
    let state = {};
    if (store && typeof store.getState === 'function') {
      try {
        state = (await store.getState()) || {};
      } catch (err) {
        warnings.push(`Không đọc được trạng thái đồng bộ: ${err?.message || err}`);
      }
    }
    const lastSyncAt = state?.last?.at || null;
    if (state?.error) {
      warnings.push(`Lần đồng bộ gần nhất báo lỗi: ${state.error}`);
    }

    let outboxPending = 0;
    try {
      const readOutbox = typeof store?.listOutbox === 'function'
        ? () => store.listOutbox()
        : (typeof root.QuizDB?.listOutbox === 'function' ? () => root.QuizDB.listOutbox() : null);
      if (readOutbox) {
        const queuedItems = await readOutbox();
        outboxPending = Array.isArray(queuedItems) ? queuedItems.length : 0;
      }
    } catch (err) {
      warnings.push(`Không đọc được hàng đợi ngoại tuyến: ${err?.message || err}`);
    }
    if (outboxPending > 0) {
      warnings.push(`Có ${outboxPending} mục đang chờ đồng bộ trong hàng đợi ngoại tuyến.`);
    }

    const problem = validate(settings);
    let supabaseReachable = false;
    let tableCount = null;
    let latencyMs = 0;

    if (problem) {
      warnings.push(problem);
    } else if (typeof f !== 'function') {
      warnings.push('Không có hàm fetch khả dụng để kiểm tra Supabase.');
    } else {
      const started = Date.now();
      try {
        const res = await f(
          base(settings) + '?select=key&key=not.in.(__probe__,__bits__,__docs__,__invite__,__attempts__,__meta__)&key=not.like.*attarch*&limit=1',
          { headers: headers(settings, { prefer: 'count=exact' }) }
        );
        latencyMs = Math.max(0, Date.now() - started);
        if (res && res.ok) {
          supabaseReachable = true;
          const range = res.headers?.get?.('content-range');
          const m = typeof range === 'string' && range.match(/\/(\d+)$/);
          if (m) {
            tableCount = Number(m[1]);
          } else {
            const rows = await res.json().catch(() => []);
            tableCount = Array.isArray(rows) ? rows.length : 0;
          }
          if (latencyMs > 3000) {
            warnings.push(`Độ trễ phản hồi Supabase cao (${latencyMs} ms).`);
          }
        } else {
          try {
            await fail(res || { status: 0, statusText: 'No response', json: async () => ({}) });
          } catch (err) {
            warnings.push(String(err?.message || err));
          }
        }
      } catch (err) {
        latencyMs = Math.max(0, Date.now() - started);
        warnings.push(`Không kết nối được Supabase: ${err?.message || err}`);
      }
    }

    if (lastSyncAt) {
      const ageMs = Date.now() - (Date.parse(lastSyncAt) || 0);
      if (ageMs > 24 * 60 * 60 * 1000) {
        warnings.push('Đã hơn 24 giờ kể từ lần đồng bộ gần nhất.');
      }
    }

    return {
      ok: Boolean(!problem && supabaseReachable),
      latencyMs,
      supabaseReachable,
      tableCount,
      lastSyncAt,
      outboxPending,
      warnings
    };
  }

  const SETUP_SQL = `-- QuizMaster: bảng Kho dùng chung + Mã mời động QR & 6 số (40s).
-- Dán toàn bộ vào Supabase → SQL Editor → Run.
create extension if not exists pgcrypto;

create table if not exists public.kho_items (
  group_code text not null,
  key        text not null,
  q          jsonb not null,
  a          jsonb,
  s          jsonb,
  updated_at timestamptz not null default now(),
  primary key (group_code, key)
);
create index if not exists kho_items_updated on public.kho_items (group_code, updated_at);
alter table public.kho_items enable row level security;

create or replace function public.kho_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists kho_touch on public.kho_items;
create trigger kho_touch before insert or update on public.kho_items
  for each row execute function public.kho_touch();

create or replace function public.kho_group() returns text language sql stable as $$
  select coalesce(current_setting('request.headers', true)::json ->> 'x-group-code', '')
$$;

drop policy if exists kho_read   on public.kho_items;
drop policy if exists kho_insert on public.kho_items;
drop policy if exists kho_update on public.kho_items;
create policy kho_read   on public.kho_items for select to anon
  using (group_code = public.kho_group() and length(group_code) >= 8);
create policy kho_insert on public.kho_items for insert to anon
  with check (group_code = public.kho_group() and length(group_code) >= 8);
create policy kho_update on public.kho_items for update to anon
  using (group_code = public.kho_group()) with check (group_code = public.kho_group());

grant select, insert, update on public.kho_items to anon;

create table if not exists public.kho_groups (
  group_code      text primary key,
  totp_secret_hex text not null,
  updated_at      timestamptz not null default now()
);
alter table public.kho_groups enable row level security;

create or replace function public.kho_totp_at(p_secret_hex text, p_counter bigint)
returns text language plpgsql immutable as $$
declare
  v_key    bytea := decode(p_secret_hex, 'hex');
  v_msg    bytea := decode(lpad(to_hex(p_counter), 16, '0'), 'hex');
  v_mac    bytea := extensions.hmac(v_msg, v_key, 'sha1');
  v_offset int   := get_byte(v_mac, 19) & 15;
  v_bin    bigint;
begin
  v_bin := ((get_byte(v_mac, v_offset) & 127)::bigint << 24)
         | ((get_byte(v_mac, v_offset + 1) & 255)::bigint << 16)
         | ((get_byte(v_mac, v_offset + 2) & 255)::bigint << 8)
         |  (get_byte(v_mac, v_offset + 3) & 255)::bigint;
  return lpad((v_bin % 1000000)::text, 6, '0');
end $$;

create or replace function public.kho_register_totp(p_secret_hex text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_group text := public.kho_group();
begin
  if length(v_group) < 8 or p_secret_hex !~ '^[0-9a-fA-F]{32,64}$' then
    raise exception 'Khóa nhóm hoặc TOTP secret không hợp lệ.';
  end if;
  insert into public.kho_groups (group_code, totp_secret_hex, updated_at)
  values (v_group, lower(p_secret_hex), now())
  on conflict (group_code) do update set totp_secret_hex = excluded.totp_secret_hex, updated_at = now();
  return true;
end $$;

create or replace function public.kho_redeem_totp(p_code text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_clean text := regexp_replace(coalesce(p_code, ''), '\\D', '', 'g');
  v_epoch bigint := extract(epoch from now())::bigint;
  v_step  bigint := v_epoch / 40;
  v_grace boolean := (v_epoch % 40) < 5;
  v_found text;
begin
  if length(v_clean) <> 6 then return ''; end if;
  select g.group_code into v_found from public.kho_groups g
  where public.kho_totp_at(g.totp_secret_hex, v_step) = v_clean
     or (v_grace and public.kho_totp_at(g.totp_secret_hex, v_step - 1) = v_clean)
  order by g.updated_at desc limit 1;
  return coalesce(v_found, '');
end $$;

grant execute on function public.kho_register_totp(text) to anon;
grant execute on function public.kho_redeem_totp(text) to anon;`;

  root.QuizSync = { ATTEMPT_ACTIVE_CAP, ATTEMPT_TOTAL_CAP, ARCH_PREFIX, slimAttempt, mergeArchive, splitAttempts, SETTINGS_KEY, STATE_KEY, DELETED_KEY, META_KEY, GROUP_RE, TOTP_RE, TOTP_STEP_SEC, REALTIME_HEARTBEAT_MS, generateTotp, otpauthUri, publishInvite, redeemInvite, mergeAnswer, mergeMeta, nextDraft, nextDeleted, validate, canEdit, createReadOnlyShareUrl, parseShareParams, exportDeltaPatch, applyDeltaPatch, run, check, rowOf, connectRealtime, healthCheck, SETUP_SQL };
  if (typeof module !== 'undefined') module.exports = root.QuizSync;
})(typeof globalThis !== 'undefined' ? globalThis : this);
