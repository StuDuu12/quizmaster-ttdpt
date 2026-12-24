/* Claude hoặc Gemini trả lời câu hỏi trong kho chưa có đáp án. Dùng chung cho background và trang Kho.
   Gọi thẳng Messages API bằng fetch: extension không có bước build để đóng gói SDK. */
(function (root) {
  'use strict';
  const MODELS = [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'], ['claude-fable-5-2', 'Fable 5.2']];
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const SETTINGS_KEY = 'quizmaster_ai';
  const ANSWERS_KEY = 'quizmaster_ai_answers';
  // Danh sách mặc định; trang cài đặt tải danh sách thật từ API khi có key (listGeminiModels).
  const GEMINI_MODELS = [['gemini-2.5-flash', 'Gemini 2.5 Flash'], ['gemini-2.5-pro', 'Gemini 2.5 Pro'], ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite']];
  const PROVIDERS = [['claude', 'Claude'], ['gemini', 'Gemini'], ['openai_compat', 'OpenAI / Ollama']];
  const DEFAULTS = {
    provider: 'claude',
    apiKey: '',
    model: 'claude-opus-5-5',
    effort: 'medium',
    autoAnswer: false,
    geminiKey: '',
    geminiModel: 'gemini-2.5-flash',
    customBaseUrl: 'http://localhost:11434/v1',
    customApiKey: '',
    customModel: 'qwen2.5:14b'
  };
  const SYSTEM = 'Bạn là trợ lý ôn tập môn Truyền thông đa phương tiện (tiếng Việt). Trả lời đúng định dạng JSON được yêu cầu.';
  function isLocalBaseUrl(url) {
    try {
      const u = new URL(String(url || '').trim());
      if (!/^https?:$/i.test(u.protocol)) return false;
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
    } catch {
      return false;
    }
  }
  const hasKey = s => {
    if (!s) return false;
    if (s.provider === 'gemini') return !!String(s.geminiKey || '').trim();
    if (s.provider === 'openai_compat') {
      if (String(s.customApiKey || '').trim()) return true;
      return isLocalBaseUrl(s.customBaseUrl);
    }
    return !!String(s.apiKey || '').trim();
  };
  const providerName = s => s?.provider === 'gemini'
    ? 'Gemini'
    : s?.provider === 'openai_compat'
      ? 'OpenAI / Ollama'
      : 'Claude';
  const modelOf = s => s?.provider === 'gemini'
    ? (s.geminiModel || DEFAULTS.geminiModel)
    : s?.provider === 'openai_compat'
      ? (s.customModel || DEFAULTS.customModel)
      : (s.model || DEFAULTS.model);
  const BUSY = new Set([429, 500, 503, 529]);
  let RETRY_MS = [2000, 5000, 12000];
  let sleep = ms => new Promise(r => setTimeout(r, ms));
  // Giãn cách giữa các câu khi hỏi hàng loạt, để không bị Chrome chặn (Request throttled).
  const PACE_MS = 1500;
  // Lỗi lặp lại ở mọi câu (key, credit, hạn mức, model sai, mạng): hỏi tiếp chỉ tốn thời gian.
  const isFatal = msg => /key|credit|hạn mức|quá tải|401|403|404|429|503|Failed to fetch|NetworkError|throttl/i.test(msg);
  const labelOf = id => [...MODELS, ...GEMINI_MODELS].find(([m]) => m === id)?.[1] || id;
  // Server-side fallback khi bị từ chối; Haiku không hỗ trợ.
  const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']);

  // Multimodal Vision (#11)
  const MAX_IMAGES = 4;
  const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
  const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  // Prompt caching threshold (#25)
  const LONG_SYLLABUS_CACHE_CHARS = 600;

  // Bang gia uoc tinh USD / 1M token [input, output] (#25)
  const MODEL_PRICING = {
    'claude-opus-5-5': [5.0, 25.0],
    'claude-sonnet-5-5': [3.0, 15.0],
    'claude-haiku-5-5': [0.8, 4.0],
    'claude-fable-5-2': [3.0, 15.0],
    'gemini-2.5-flash': [0.3, 2.5],
    'gemini-2.5-pro': [1.25, 10.0],
    'gemini-2.5-flash-lite': [0.1, 0.4]
  };

  // Nhom dong nghia chuyen nganh Truyen thong da phuong tien (da bo dau, chu thuong) (#15)
  const SYLLABUS_SYNONYMS = [
    ['ami', 'bipolar', 'luong cuc'],
    ['song cong', 'song cong toan phan', 'full duplex', 'fullduplex'],
    ['ban song cong', 'half duplex', 'halfduplex'],
    ['don cong', 'simplex'],
    ['ma vong', 'crc', 'cyclic redundancy check'],
    ['luong tu hoa', 'quantization', 'muc luong tu', 'buoc luong tu'],
    ['lay mau', 'sampling', 'tan so lay mau'],
    ['ma duong', 'line coding', 'dinh dang ma duong', 'ma duong truyen'],
    ['nen khong mat du lieu', 'nen khong mat mat', 'lossless', 'khong mat mat'],
    ['huffman', 'ma entropy', 'entropy coding'],
    ['pcm', 'dieu che xung ma', 'pulse code modulation'],
    ['do sau mau', 'do sau diem anh', 'pixel depth', 'bit depth', 'bpp'],
    ['ty so tin hieu nhieu', 'snr', 'signal to noise'],
    ['ty le loi bit', 'ber', 'bit error ratio', 'bit error rate'],
    ['tre truyen dan', 'tre lan truyen', 'propagation delay'],
    ['tre dong bo', 'tre truyen tai', 'transmission delay'],
    ['ty le khung hinh', 'frame rate', 'fps'],
    ['anh tinh', 'still image', 'bitmap', 'raster'],
    ['do hoa', 'graphics', 'vector'],
    ['tin hieu tuong tu', 'analog'],
    ['tin hieu so', 'digital'],
    ['unipolar', 'don cuc']
  ];

  // Sap xep cum tu dong nghia theo chieu dai giam dan de cum dai uu tien truoc (vd: "ban song cong" truoc "song cong").
  const SYNONYM_TRIGGERS = SYLLABUS_SYNONYMS
    .flatMap((group, groupIdx) => group.map(phrase => ({ phrase, groupIdx })))
    .sort((a, b) => b.phrase.length - a.phrase.length);
  const SYNONYM_PHRASE_TO_GROUP = new Map(SYNONYM_TRIGGERS.map(t => [t.phrase, t.groupIdx]));
  const SYNONYM_REGEX = new RegExp(`\\b(?:${SYNONYM_TRIGGERS.map(t => t.phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g');

  const VI_FOLD_MAP = {
    'à': 'a', 'á': 'a', 'ả': 'a', 'ã': 'a', 'ạ': 'a', 'ă': 'a', 'ằ': 'a', 'ắ': 'a', 'ẳ': 'a', 'ẵ': 'a', 'ặ': 'a',
    'â': 'a', 'ầ': 'a', 'ấ': 'a', 'ẩ': 'a', 'ẫ': 'a', 'ậ': 'a', 'è': 'e', 'é': 'e', 'ẻ': 'e', 'ẽ': 'e', 'ẹ': 'e',
    'ê': 'e', 'ề': 'e', 'ế': 'e', 'ể': 'e', 'ễ': 'e', 'ệ': 'e', 'ì': 'i', 'í': 'i', 'ỉ': 'i', 'ĩ': 'i', 'ị': 'i',
    'ò': 'o', 'ó': 'o', 'ỏ': 'o', 'õ': 'o', 'ọ': 'o', 'ô': 'o', 'ồ': 'o', 'ố': 'o', 'ổ': 'o', 'ỗ': 'o', 'ộ': 'o',
    'ơ': 'o', 'ờ': 'o', 'ớ': 'o', 'ở': 'o', 'ỡ': 'o', 'ợ': 'o', 'ù': 'u', 'ú': 'u', 'ủ': 'u', 'ũ': 'u', 'ụ': 'u',
    'ư': 'u', 'ừ': 'u', 'ứ': 'u', 'ử': 'u', 'ữ': 'u', 'ự': 'u', 'ỳ': 'y', 'ý': 'y', 'ỷ': 'y', 'ỹ': 'y', 'ỵ': 'y',
    'đ': 'd'
  };

  const VI_STOPWORDS = new Set([
    'la', 'va', 'cua', 'cac', 'cho', 'voi', 'khi', 'thi', 'nay', 'nhu',
    'nao', 'cau', 'hoi', 'chon', 'dap', 'trong', 'mot', 'nhung',
    'duoc', 'theo', 'hoac', 'gi', 'nhieu', 'bao', 'hay', 'neu',
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'which', 'how', 'are', 'is'
  ]);

  const typeOf = q => root.QuizCore ? root.QuizCore.typeOf(q) : q.type;
  const steps = q => (q.sequenceItems?.length ? q.sequenceItems : q.steps) || [];
  // shortcut: số phần tử nêu trong prompt, không đặt minItems/maxItems (structured outputs giới hạn các ràng buộc này).
  const list = (_count, schema) => ({ type: 'array', items: schema });
  const obj = props => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false });

  function schemaFor(q, eliminated = []) {
    const type = typeOf(q);
    if (type === 'match') {
      const a = (q.matchData?.colA || []).map(v => v.key), b = (q.matchData?.colB || []).map(v => v.key);
      return obj({ pairs: list(a.length, obj({ a: { type: 'string', enum: a }, b: { type: 'string', enum: b } })) });
    }
    if (type === 'sequences') return obj({ order: list(steps(q).length, { type: 'string', enum: steps(q) }) });
    if (type === 'fill') return obj({ blanks: list(q.blankCount || 1, { type: 'string' }) });
    let opts = q.options || [];
    if (q.selectionMode === 'single' && Array.isArray(eliminated) && eliminated.length) {
      const norm = s => root.QuizCore ? root.QuizCore.normalize(s) : String(s || '').trim().toLowerCase();
      const bad = new Set(eliminated.flatMap(e => (e?.value?.choices?.length === 1 ? [norm(e.value.choices[0])] : [])));
      const filtered = opts.filter(o => !bad.has(norm(o)));
      if (filtered.length >= 1) opts = filtered;
    }
    return obj({ choices: list(q.selectionMode === 'single' ? 1 : 0, { type: 'string', enum: opts }) });
  }

  // ---------- (#11) Multimodal Vision: Chuan hoa & tai anh cau hoi ----------
  function normalizeMimeType(raw, bytes, url) {
    let mime = String(raw || '').split(';')[0].trim().toLowerCase();
    if (mime === 'image/jpg') mime = 'image/jpeg';
    if (ALLOWED_IMAGE_TYPES.has(mime)) return mime;
    if (bytes && bytes.length >= 3) {
      if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
      if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
      if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
      if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
          bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    }
    if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
      const cleanUrl = String(url || '').split(/[?#]/)[0].toLowerCase();
      if (/\.png$/.test(cleanUrl)) return 'image/png';
      if (/\.jpe?g$/.test(cleanUrl)) return 'image/jpeg';
      if (/\.gif$/.test(cleanUrl)) return 'image/gif';
      if (/\.webp$/.test(cleanUrl)) return 'image/webp';
    }
    return '';
  }

  function bytesToBase64(bytes) {
    if (!bytes || !bytes.length) return '';
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return typeof btoa === 'function' ? btoa(binary) : '';
  }

  function parseDataUrl(value, url = '', source = 'inline') {
    if (typeof value !== 'string') return null;
    const m = value.trim().match(/^data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!m) return null;
    const mediaType = normalizeMimeType(m[1]);
    const data = m[2].replace(/\s+/g, '');
    if (!mediaType || !data) return null;
    return {
      url: url || '',
      mediaType,
      mimeType: mediaType,
      data,
      dataUrl: `data:${mediaType};base64,${data}`,
      source
    };
  }

  function normalizeImageEntry(entry, url = '', source = 'cache') {
    if (!entry) return null;
    if (typeof entry === 'string') return parseDataUrl(entry, url, source);
    if (typeof entry === 'object') {
      const entryUrl = entry.url || url || '';
      if (typeof entry.dataUrl === 'string') return parseDataUrl(entry.dataUrl, entryUrl, source);
      if (typeof entry.data === 'string') {
        if (entry.data.startsWith('data:')) return parseDataUrl(entry.data, entryUrl, source);
        const mediaType = normalizeMimeType(entry.mediaType || entry.mimeType || entry.media_type);
        const data = entry.data.replace(/\s+/g, '');
        if (mediaType && data) {
          return {
            url: entryUrl,
            mediaType,
            mimeType: mediaType,
            data,
            dataUrl: `data:${mediaType};base64,${data}`,
            source
          };
        }
      }
    }
    return null;
  }

  function readBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      if (typeof FileReader === 'undefined') { reject(new Error('No FileReader')); return; }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('FileReader error'));
      reader.readAsDataURL(blob);
    });
  }

  async function fetchImageAsEntry(url, fetchFn, maxBytes) {
    if (!fetchFn || !url) return null;
    try {
      const res = await fetchFn(url);
      if (!res || !res.ok) return null;
      let ct = '';
      if (res.headers && typeof res.headers.get === 'function') ct = res.headers.get('content-type') || '';
      else if (res.headers && typeof res.headers === 'object') ct = res.headers['content-type'] || res.headers['Content-Type'] || '';
      if (ct && /^(text\/|application\/json)/i.test(ct.trim())) return null;

      let bytes = null;
      if (typeof res.arrayBuffer === 'function') {
        const buf = await res.arrayBuffer();
        if (buf) bytes = new Uint8Array(buf);
      } else if (typeof res.blob === 'function') {
        const blob = await res.blob();
        if (!blob) return null;
        if (!ct && blob.type) ct = blob.type;
        if (typeof blob.arrayBuffer === 'function') {
          bytes = new Uint8Array(await blob.arrayBuffer());
        } else {
          const dataUrl = await readBlobAsDataUrl(blob);
          return parseDataUrl(dataUrl, url, 'fetch');
        }
      } else {
        return null;
      }

      if (!bytes || !bytes.length || bytes.length > maxBytes) return null;
      const mediaType = normalizeMimeType(ct, bytes, url);
      if (!mediaType) return null;
      const data = bytesToBase64(bytes);
      if (!data) return null;
      return {
        url,
        mediaType,
        mimeType: mediaType,
        data,
        dataUrl: `data:${mediaType};base64,${data}`,
        source: 'fetch'
      };
    } catch {
      return null;
    }
  }

  async function resolveQuestionImages(q, opts = {}) {
    if (!q || typeof q !== 'object') return [];
    const options = typeof opts === 'function' ? { fetch: opts } : (opts || {});
    if (options.includeImages === false || options.vision === false) return [];
    const maxImages = Math.max(0, Math.min(MAX_IMAGES, Math.floor(Number(options.maxImages ?? MAX_IMAGES))));
    if (maxImages <= 0) return [];
    const maxBytes = Math.max(1024, Number(options.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES));

    const resolved = [];
    const seenData = new Set();
    const handledUrls = new Set();
    const pushEntry = entry => {
      if (!entry || !entry.data || resolved.length >= maxImages) return false;
      if (seenData.has(entry.data)) return false;
      seenData.add(entry.data);
      if (entry.url) handledUrls.add(entry.url);
      resolved.push(entry);
      return true;
    };

    // 1. Anh truyen truc tiep qua opts.images
    if (Array.isArray(options.images)) {
      for (const item of options.images) {
        if (resolved.length >= maxImages) break;
        pushEntry(normalizeImageEntry(item, '', 'pre-cached'));
      }
    }

    // 2. Anh da luu san tren cau hoi: q._imageDataUrls / q.imageDataUrls
    let positionalPreCached = 0;
    for (const field of ['_imageDataUrls', 'imageDataUrls']) {
      const pre = q[field];
      if (!pre || resolved.length >= maxImages) continue;
      if (Array.isArray(pre)) {
        for (const item of pre) {
          if (resolved.length >= maxImages) break;
          const entry = normalizeImageEntry(item, '', 'pre-cached');
          if (pushEntry(entry) && !entry.url) positionalPreCached++;
        }
      } else if (typeof pre === 'object') {
        for (const [u, val] of Object.entries(pre)) {
          if (resolved.length >= maxImages) break;
          pushEntry(normalizeImageEntry(val, u, 'pre-cached'));
        }
      }
    }

    if (resolved.length >= maxImages) return resolved;

    // 3. Thu thap URL anh tu q.images va q.imageUrl
    const rawUrls = [];
    if (Array.isArray(q.images)) rawUrls.push(...q.images);
    if (q.imageUrl) rawUrls.push(q.imageUrl);
    const uniqueUrls = [...new Set(rawUrls.filter(u => typeof u === 'string' && u.trim()).map(u => u.trim()))];

    // Bo qua cac URL da duoc cung cap qua mang pre-cached khong co khoa URL
    const remainingUrls = [];
    let skipPositional = positionalPreCached;
    for (const u of uniqueUrls) {
      if (handledUrls.has(u)) continue;
      if (skipPositional > 0 && !u.startsWith('data:')) { skipPositional--; continue; }
      remainingUrls.push(u);
    }

    const getImageFn = typeof options.getImage === 'function'
      ? options.getImage
      : (options.useDb !== false && typeof root.QuizDB?.getImage === 'function'
        ? url => root.QuizDB.getImage(url)
        : null);
    const allowFetch = options.allowFetch !== false;
    const fetchFn = !allowFetch
      ? null
      : (typeof options.imageFetch === 'function'
        ? options.imageFetch
        : typeof options.fetchImpl === 'function'
          ? options.fetchImpl
          : typeof options.fetch === 'function'
            ? options.fetch
            : (options.fetch === null || options.fetchImpl === null)
              ? null
              : (typeof root.fetch === 'function' ? root.fetch.bind(root) : null));

    for (const url of remainingUrls) {
      if (resolved.length >= maxImages) break;
      if (url.startsWith('data:')) {
        pushEntry(parseDataUrl(url, '', 'inline'));
        continue;
      }
      let entry = null;
      if (getImageFn) {
        try {
          const cached = await getImageFn(url);
          entry = normalizeImageEntry(cached, url, 'cache');
        } catch {}
      }
      if (!entry && fetchFn) {
        entry = await fetchImageAsEntry(url, fetchFn, maxBytes);
      }
      pushEntry(entry);
    }

    return resolved;
  }

  // ---------- (#15) Hybrid BM25 + Vietnamese Bigram + Technical Synonym Syllabus RAG ----------
  function foldText(s) {
    return String(s || '').toLowerCase().replace(/[^\x00-\x7f]/g, ch => VI_FOLD_MAP[ch] || ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  }

  function rawTokenize(s) {
    return foldText(s).match(/[a-z0-9]{2,}/g) || [];
  }

  function extractBigrams(rawTokens) {
    const out = [];
    for (let i = 0; i < rawTokens.length - 1; i++) {
      out.push(`${rawTokens[i]} ${rawTokens[i + 1]}`);
    }
    return out;
  }

  function expandQueryTerms(rawText) {
    const rawTokens = rawTokenize(rawText);
    const unigrams = new Map();
    const bigrams = new Map();
    const phrases = new Map();

    const addWeight = (map, key, w) => {
      if (!key) return;
      const prev = map.get(key) || 0;
      if (w > prev) map.set(key, w);
    };

    for (const t of rawTokens) {
      if (!VI_STOPWORDS.has(t)) addWeight(unigrams, t, 1.0);
    }
    for (const bg of extractBigrams(rawTokens)) {
      addWeight(bigrams, bg, 1.0);
    }

    // Kich hoat mo rong dong nghia theo thu tu cum tu dai nhat truoc
    let remaining = ` ${rawTokens.join(' ')} `;
    const triggeredGroups = new Set();
    for (const { phrase, groupIdx } of SYNONYM_TRIGGERS) {
      const needle = ` ${phrase} `;
      if (remaining.includes(needle)) {
        triggeredGroups.add(groupIdx);
        remaining = remaining.split(needle).join('  ');
      }
    }

    for (const gIdx of triggeredGroups) {
      for (const syn of SYLLABUS_SYNONYMS[gIdx]) {
        const sTokens = rawTokenize(syn);
        for (const t of sTokens) {
          if (!VI_STOPWORDS.has(t)) addWeight(unigrams, t, 0.85);
        }
        for (const bg of extractBigrams(sTokens)) {
          addWeight(bigrams, bg, 0.85);
        }
        if (sTokens.length >= 2) {
          addWeight(phrases, sTokens.join(' '), 0.85);
        }
      }
    }

    return { unigrams, bigrams, phrases };
  }

  function splitDocIntoChunks(doc, snippetLength) {
    const content = String(doc?.content || '').trim();
    if (!content) return [];
    const docId = String(doc.id || doc.title || 'doc');
    const docTitle = String(doc.title || doc.fileName || docId);
    const titleFold = ` ${rawTokenize(docTitle).join(' ')} `;
    const blocks = content.split(/(?=\[(?:Trang|Slide)\s*\d+\])/i);
    const chunks = [];

    for (const block of blocks) {
      const trimmed = block.trim();
      if (trimmed.length < 20) continue;
      let slideRef = '';
      let body = trimmed;
      const refMatch = trimmed.match(/^\[((?:Trang|Slide)\s*\d+)\]\s*/i);
      if (refMatch) {
        slideRef = refMatch[1].replace(/\s+/g, ' ').trim();
        body = trimmed.slice(refMatch[0].length).trim();
      }
      if (body.length < 20) continue;

      const parts = (!slideRef || body.length > 900) ? body.split(/\n{2,}/) : [body];
      for (const p of parts) {
        const cleanBody = p.trim();
        if (cleanBody.length < 20) continue;
        const rawTokens = rawTokenize(cleanBody);
        const contentTokens = rawTokens.filter(t => !VI_STOPWORDS.has(t));
        if (!contentTokens.length) continue;

        const tf = new Map();
        for (const t of contentTokens) tf.set(t, (tf.get(t) || 0) + 1);
        const bgList = extractBigrams(rawTokens);
        const bigramTf = new Map();
        for (const bg of bgList) bigramTf.set(bg, (bigramTf.get(bg) || 0) + 1);

        const compact = cleanBody.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
        chunks.push({
          docId,
          docTitle,
          slideRef,
          snippet: compact.slice(0, snippetLength),
          folded: ` ${rawTokens.join(' ')} `,
          bodyKey: foldText(compact).replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 180),
          titleFold,
          tf,
          bigramTf,
          docLen: contentTokens.length
        });
      }
    }
    return chunks;
  }

  const syllabusIndexCache = new WeakMap();

  function getSyllabusIndex(docs, snippetLength = 600) {
    const sig = `${docs.length}:${snippetLength}:${docs.map(d => `${d?.id || ''}:${d?.rev || 0}:${String(d?.content || '').length}`).join('|')}`;
    const cached = syllabusIndexCache.get(docs);
    if (cached && cached.sig === sig) return cached;

    const chunks = [];
    for (const d of docs) {
      if (!d || d.deleted) continue;
      chunks.push(...splitDocIntoChunks(d, snippetLength));
    }

    const df = new Map();
    const bigramDf = new Map();
    let totalLen = 0;
    for (const ch of chunks) {
      totalLen += ch.docLen;
      for (const t of ch.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
      for (const bg of ch.bigramTf.keys()) bigramDf.set(bg, (bigramDf.get(bg) || 0) + 1);
    }

    const index = {
      sig,
      chunks,
      df,
      bigramDf,
      avgdl: chunks.length ? totalLen / chunks.length : 1
    };
    syllabusIndexCache.set(docs, index);
    return index;
  }

  function queryTextFromInput(q) {
    if (typeof q === 'string') return q;
    if (!q || typeof q !== 'object') return '';
    return [
      q.question || '',
      ...(Array.isArray(q.options) ? q.options : []),
      ...steps(q),
      ...((q.matchData?.colA || []).map(x => x?.text || '')),
      ...((q.matchData?.colB || []).map(x => x?.text || ''))
    ].join(' ');
  }

  function searchSyllabus(q, opts = {}) {
    const docs = Array.isArray(opts.docs)
      ? opts.docs
      : (typeof root.QuizSyllabus?.getDocs === 'function'
        ? root.QuizSyllabus.getDocs()
        : root.DEFAULT_SYLLABUS_DOCS);
    if (!Array.isArray(docs) || !docs.length) return { text: '', citations: [] };

    const rawQuery = queryTextFromInput(q);
    if (!rawQuery.trim()) return { text: '', citations: [] };

    const maxChars = Math.max(100, Number(opts.maxChars ?? 1800));
    const topK = Math.max(1, Math.floor(Number(opts.topK ?? 4) || 4));
    const minScore = Number(opts.minScore ?? 0.2);
    const snippetLength = Math.max(100, Number(opts.snippetLength ?? 600));

    const { unigrams, bigrams, phrases } = expandQueryTerms(rawQuery);
    if (!unigrams.size && !bigrams.size) return { text: '', citations: [] };

    const index = getSyllabusIndex(docs, snippetLength);
    const N = index.chunks.length;
    if (!N) return { text: '', citations: [] };

    const k1 = 1.5;
    const b = 0.75;
    const scored = [];

    for (const ch of index.chunks) {
      let score = 0;
      const normLen = 1 - b + b * (ch.docLen / index.avgdl);

      // BM25 unigram TF-IDF
      for (const [term, w] of unigrams.entries()) {
        const tf = ch.tf.get(term);
        if (!tf) continue;
        const dFreq = index.df.get(term) || 0;
        const idf = Math.log(1 + (N - dFreq + 0.5) / (dFreq + 0.5));
        score += w * idf * ((tf * (k1 + 1)) / (tf + k1 * normLen));
      }

      // Tang trong so 2-gram tieng Viet / cum tu thuat ngu
      for (const [bg, w] of bigrams.entries()) {
        const tf = ch.bigramTf.get(bg);
        if (!tf) continue;
        const dFreq = index.bigramDf.get(bg) || 0;
        const idf = Math.log(1 + (N - dFreq + 0.5) / (dFreq + 0.5));
        score += w * 1.6 * idf * ((tf * (k1 + 1)) / (tf + k1 * normLen));
      }

      // Thuong them khi khop nguyen cum dong nghia da tu (vd: "nen khong mat du lieu", "dieu che xung ma")
      for (const [phrase, w] of phrases.entries()) {
        if (ch.folded.includes(` ${phrase} `)) score += 1.5 * w;
      }

      // Chi cong diem phu theo tieu de tai lieu khi ban than doan noi dung co khop
      if (score > 0) {
        for (const [term, w] of unigrams.entries()) {
          if (ch.titleFold.includes(` ${term} `)) score += 0.15 * w;
        }
        for (const [bg, w] of bigrams.entries()) {
          if (ch.titleFold.includes(` ${bg} `)) score += 0.25 * w;
        }
      }

      if (score >= minScore) {
        scored.push({
          docId: ch.docId,
          docTitle: ch.docTitle,
          slideRef: ch.slideRef,
          score: Number(score.toFixed(3)),
          snippet: ch.snippet,
          bodyKey: ch.bodyKey
        });
      }
    }

    scored.sort((a, bHit) => bHit.score - a.score);

    const citations = [];
    const seenBody = new Set();
    let out = '';
    let len = 0;

    for (const hit of scored) {
      if (citations.length >= topK) break;
      if (hit.bodyKey && seenBody.has(hit.bodyKey)) continue;
      const head = hit.slideRef ? `${hit.docTitle} - ${hit.slideRef}` : hit.docTitle;
      let snippet = hit.snippet;
      let line = `- [${head}]: ${snippet}\n`;
      if (len + line.length > maxChars) {
        const remain = maxChars - len - (`- [${head}]: \n`).length;
        if (remain < 80) break;
        snippet = snippet.slice(0, remain).trim();
        line = `- [${head}]: ${snippet}\n`;
      }
      seenBody.add(hit.bodyKey);
      out += line;
      len += line.length;
      citations.push({
        docId: hit.docId,
        docTitle: hit.docTitle,
        slideRef: hit.slideRef,
        score: hit.score,
        snippet
      });
    }

    return { text: out.trim(), citations };
  }

  function builtInSyllabusContext(q, maxChars = 1800, opts = {}) {
    return searchSyllabus(q, { ...opts, maxChars }).text;
  }

  function resolveSyllabusForQuestion(q, opts = {}) {
    if (q?._syllabusContext) {
      return {
        text: String(q._syllabusContext),
        citations: Array.isArray(q._syllabusCitations) ? q._syllabusCitations : []
      };
    }
    const docs = Array.isArray(opts.syllabusDocs)
      ? opts.syllabusDocs
      : Array.isArray(opts.docs)
        ? opts.docs
        : (typeof root.QuizSyllabus?.getDocs === 'function'
          ? root.QuizSyllabus.getDocs()
          : (Array.isArray(root.DEFAULT_SYLLABUS_DOCS) ? root.DEFAULT_SYLLABUS_DOCS : null));
    if (Array.isArray(docs) && docs.length) {
      return searchSyllabus(q, {
        docs,
        maxChars: opts.maxSyllabusChars || 1800,
        topK: opts.syllabusTopK || 4
      });
    }
    if (typeof root.QuizSyllabus?.searchContext === 'function') {
      const text = root.QuizSyllabus.searchContext(q, opts.maxSyllabusChars || 1800) || '';
      return { text, citations: [] };
    }
    return { text: '', citations: [] };
  }

  function formatValueForPrompt(q, value) {
    if (root.QuizVerifier?.formatAnswerPreview) return root.QuizVerifier.formatAnswerPreview(q, value);
    if (!value) return '';
    if (value.choices) return value.choices.join(' | ');
    if (value.blanks) return value.blanks.join(' | ');
    if (value.order) return value.order.join(' -> ');
    if (value.pairs) return value.pairs.map(p => `${p.a} -> ${p.b}`).join(', ');
    return JSON.stringify(value);
  }

  function promptFor(q, eliminated = [], opts = {}) {
    const type = typeOf(q);
    const lines = [`Câu hỏi: ${q.question}`];
    if (type === 'match') {
      lines.push('Cột A:', ...(q.matchData?.colA || []).map(v => `${v.key}. ${v.text}`), 'Cột B:', ...(q.matchData?.colB || []).map(v => `${v.key}. ${v.text}`));
      lines.push('Ghép mỗi mục cột A với đúng một mục cột B.');
    } else if (type === 'sequences') {
      lines.push('Các bước (đang xáo trộn):', ...steps(q).map(s => `- ${s}`), 'Trả về các bước theo thứ tự đúng.');
    } else if (type === 'fill') {
      lines.push(`Điền ${q.blankCount || 1} chỗ trống, theo thứ tự xuất hiện. Chỉ ghi từ/cụm từ cần điền.`);
    } else {
      lines.push('Các phương án:', ...(q.options || []).map(o => `- ${o}`));
      lines.push(q.selectionMode === 'single' ? 'Chọn đúng một phương án.' : 'Có thể có nhiều phương án đúng; chọn tất cả phương án đúng.');
    }
    if (Array.isArray(eliminated) && eliminated.length) {
      const previews = eliminated.map(e => formatValueForPrompt(q, e?.value || e)).filter(Boolean);
      if (previews.length) {
        lines.push('\nCÁC ĐÁP ÁN SAU ĐÃ BỊ HỆ THỐNG CHỨNG MINH SAI (TUYỆT ĐỐI KHÔNG CHỌN LẠI):', ...previews.map(p => `- ${p}`));
      }
    }
    const math = root.QuizVerifier?.verifyMath ? root.QuizVerifier.verifyMath(q) : null;
    if (math) {
      lines.push(`\nKiểm tra công thức xác định: ${math.formula} = ${math.display}${math.suggestedChoice ? ` (khớp phương án: ${math.suggestedChoice})` : ''}.`);
    }
    const ctx = opts && typeof opts.syllabusText === 'string'
      ? opts.syllabusText
      : resolveSyllabusForQuestion(q, opts).text;
    if (ctx) lines.push('\nTrích đoạn giáo trình môn học liên quan (ưu tiên bám sát tài liệu này):', ctx);
    return lines.join('\n');
  }

  // Kiểm tra câu đủ dữ liệu để hỏi (thiếu lựa chọn thì schema rỗng, không hỏi được).
  function answerable(q) {
    const type = typeOf(q);
    if (type === 'match') return !!(q.matchData?.colA?.length && q.matchData?.colB?.length);
    if (type === 'sequences') return steps(q).length > 1;
    if (type === 'fill') return true;
    return !!q.options?.length;
  }

  async function callStructured(s, systemPrompt, userPrompt, schema, fetchImpl, callOpts = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        if (s.provider === 'gemini') return await callGeminiRaw(s, systemPrompt, userPrompt, schema, fetchImpl, callOpts);
        if (s.provider === 'openai_compat') return await callOpenAICompatRaw(s, systemPrompt, userPrompt, schema, fetchImpl, callOpts);
        return await callClaudeRaw(s, systemPrompt, userPrompt, schema, fetchImpl, callOpts);
      } catch (err) {
        if (BUSY.has(err.status) && attempt < RETRY_MS.length) { await sleep(RETRY_MS[attempt]); continue; }
        if (BUSY.has(err.status)) throw Object.assign(new Error(`${providerName(s)} đang quá tải (${err.status}) sau ${RETRY_MS.length + 1} lần thử. Đợi vài phút hoặc chọn model khác.`), { status: err.status });
        if (err instanceof TypeError && /fetch/i.test(err.message)) throw new Error(`Không kết nối được ${providerName(s)} (Failed to fetch). Kiểm tra mạng hoặc tải lại extension.`);
        throw err;
      }
    }
  }

  async function ask(settings, q, fetchOrOpts = root.fetch.bind(root)) {
    const isFn = typeof fetchOrOpts === 'function';
    const opts = isFn ? {} : (fetchOrOpts || {});
    const fetchImpl = isFn ? fetchOrOpts : (opts.fetch || root.fetch.bind(root));
    const eliminated = opts.eliminated || [];
    const s = { ...DEFAULTS, ...settings };
    if (!hasKey(s)) throw new Error(`Chưa nhập API key ${providerName(s)}.`);
    if (!answerable(q)) throw new Error(`Câu này chưa đủ lựa chọn/cột/bước để hỏi ${providerName(s)}.`);

    const rag = resolveSyllabusForQuestion(q, opts);
    const images = await resolveQuestionImages(q, {
      images: opts.images,
      getImage: opts.getImage,
      imageFetch: opts.imageFetch,
      fetch: opts.imageFetch || fetchImpl,
      includeImages: opts.includeImages,
      vision: opts.vision,
      maxImages: opts.maxImages,
      useDb: opts.useDb,
      allowFetch: opts.allowImageFetch
    });

    const userPrompt = promptFor(q, eliminated, { syllabusText: rag.text });
    const value = await callStructured(s, SYSTEM, userPrompt, schemaFor(q, eliminated), fetchImpl, {
      images,
      syllabusContext: rag.text,
      promptCaching: opts.promptCaching,
      cachePrompt: opts.cachePrompt,
      sharedContext: opts.sharedContext
    });

    const out = {
      // AI chỉ trả về số cột B; lưu kèm chữ vì số sẽ khác khi LMS xáo cột.
      value: typeOf(q) === 'match' && root.QuizCore ? { ...value, pairs: root.QuizCore.rekeyMatchPairs(q, value) } : value,
      by: s.provider,
      model: modelOf(s),
      effort: s.effort,
      at: new Date().toISOString()
    };
    if (rag.citations.length) out.citations = rag.citations;
    if (images.length) out.imageCount = images.length;
    return out;
  }

  function hasSecondaryCustomProvider(s) {
    if (!s) return false;
    if (s.provider === 'openai_compat') return hasKey(s);
    if (String(s.customApiKey || '').trim()) return true;
    return Boolean(s.customEnabled && isLocalBaseUrl(s.customBaseUrl));
  }

  function getConfiguredProviders(s) {
    const order = [];
    const pushIf = p => {
      if (!order.includes(p)) order.push(p);
    };
    if (hasKey(s)) pushIf(s.provider);
    if (String(s.apiKey || '').trim()) pushIf('claude');
    if (String(s.geminiKey || '').trim()) pushIf('gemini');
    if (hasSecondaryCustomProvider(s)) pushIf('openai_compat');
    return order;
  }

  // Kiểm định phản biện độc lập (Critic): ưu tiên dùng model/nhà cung cấp KHÁC với bản nháp nếu có đủ 2 key.
  async function verify(settings, q, draft, optsOrFn = {}) {
    const isFn = typeof optsOrFn === 'function';
    const opts = isFn ? {} : (optsOrFn || {});
    const fetchImpl = isFn ? optsOrFn : (opts.fetch || root.fetch.bind(root));
    const eliminated = opts.eliminated || [];
    const base = { ...DEFAULTS, ...settings };
    let critic = { ...base };
    let crossModel = false;
    const customReady = hasSecondaryCustomProvider(base);
    if (draft?.by === 'gemini') {
      if (base.apiKey) { critic.provider = 'claude'; crossModel = true; }
      else if (customReady) { critic.provider = 'openai_compat'; crossModel = true; }
    } else if (draft?.by === 'claude') {
      if (base.geminiKey) { critic.provider = 'gemini'; crossModel = true; }
      else if (customReady) { critic.provider = 'openai_compat'; crossModel = true; }
    } else if (draft?.by === 'openai_compat') {
      if (base.apiKey) { critic.provider = 'claude'; crossModel = true; }
      else if (base.geminiKey) { critic.provider = 'gemini'; crossModel = true; }
    }
    if (!hasKey(critic)) {
      if (base.geminiKey) critic.provider = 'gemini';
      else if (base.apiKey) critic.provider = 'claude';
      else if (customReady) critic.provider = 'openai_compat';
      else throw new Error(`Chưa nhập API key ${providerName(base)}.`);
    }
    if (!answerable(q)) throw new Error('Câu này chưa đủ dữ liệu cấu trúc để kiểm định.');

    const rag = resolveSyllabusForQuestion(q, opts);
    const images = await resolveQuestionImages(q, {
      images: opts.images,
      getImage: opts.getImage,
      imageFetch: opts.imageFetch,
      fetch: opts.imageFetch || fetchImpl,
      includeImages: opts.includeImages,
      vision: opts.vision,
      maxImages: opts.maxImages,
      useDb: opts.useDb,
      allowFetch: opts.allowImageFetch
    });

    const mathCheck = root.QuizVerifier?.verifyMath ? root.QuizVerifier.verifyMath(q, draft?.value) : null;
    const draftText = formatValueForPrompt(q, draft?.value);
    const criticSystem = 'Bạn là giám khảo phản biện độc lập môn Truyền thông đa phương tiện. Nhiệm vụ: kiểm tra cực kỳ khắt khe xem ĐÁP ÁN TẠM là đúng (agree), sai (disagree) hay chưa chắc chắn (uncertain) dựa trên giáo trình và logic kỹ thuật. Luôn tìm bẫy câu chữ, sai đơn vị bit/Byte, sai pha mã đường, hoặc ghép sai cột. Trả về đúng định dạng JSON.';
    const criticPrompt = [
      promptFor(q, eliminated, { syllabusText: rag.text }),
      '',
      `ĐÁP ÁN TẠM CẦN KIỂM ĐỊNH: ${draftText || '(trống)'}`,
      mathCheck ? `Kết quả đối chiếu công thức xác định: ${mathCheck.formula} = ${mathCheck.display} (${mathCheck.matchesDraft === true ? 'KHỚP đáp án tạm' : mathCheck.matchesDraft === false ? 'LỆCH với đáp án tạm!' : 'tham khảo'}).` : '',
      '',
      'Hãy đánh giá độc lập:',
      '- verdict: "agree" nếu đáp án tạm hoàn toàn chính xác, "disagree" nếu đáp án tạm sai hoặc thiếu, "uncertain" nếu câu hỏi mơ hồ.',
      '- confidence: số nguyên 0-100 thể hiện độ chắc chắn.',
      '- citation: tên tài liệu & trang slide giáo trình làm căn cứ (nếu có trong trích đoạn, vd "03. Tín hiệu - Trang 12"; nếu không có ghi "Kiến thức chuyên môn").',
      '- reason: giải thích ngắn gọn tối đa 2 câu.',
      '- suggested: nếu verdict là "agree" hãy điền đúng đáp án tạm; nếu "disagree" hoặc "uncertain" hãy điền đáp án chính xác bạn đề xuất.'
    ].filter(Boolean).join('\n');

    const vSchema = obj({
      verdict: { type: 'string', enum: ['agree', 'disagree', 'uncertain'] },
      confidence: { type: 'integer' },
      citation: { type: 'string' },
      reason: { type: 'string' },
      suggested: schemaFor(q, eliminated)
    });

    const res = await callStructured(critic, criticSystem, criticPrompt, vSchema, fetchImpl, {
      images,
      syllabusContext: rag.text,
      promptCaching: opts.promptCaching,
      cachePrompt: opts.cachePrompt,
      sharedContext: opts.sharedContext
    });
    const conf = Math.max(0, Math.min(100, Number(res.confidence) || 0));
    const out = {
      verdict: res.verdict || 'uncertain',
      confidence: conf,
      citation: String(res.citation || '').trim(),
      reason: String(res.reason || '').trim(),
      suggested: res.suggested || null,
      mathCheck: mathCheck ? { formula: mathCheck.formula, display: mathCheck.display, matchesDraft: mathCheck.matchesDraft } : null,
      by: critic.provider,
      model: modelOf(critic),
      crossModel,
      at: new Date().toISOString()
    };
    if (rag.citations.length) out.citations = rag.citations;
    if (images.length) out.imageCount = images.length;
    return out;
  }

  function shouldUseClaudeCache(s, userPrompt, callOpts = {}) {
    if (callOpts.promptCaching === false || callOpts.cachePrompt === false) return false;
    if (s.promptCaching === false || s.cachePrompt === false) return false;
    if (callOpts.promptCaching === true || callOpts.cachePrompt === true) return true;
    if (s.promptCaching === true || s.cachePrompt === true) return true;
    if (callOpts.sharedContext && String(callOpts.sharedContext).length > 0) return true;
    if (callOpts.syllabusContext && String(callOpts.syllabusContext).length >= LONG_SYLLABUS_CACHE_CHARS) return true;
    if (typeof userPrompt === 'string' && userPrompt.includes('Trích đoạn giáo trình') && userPrompt.length >= 800) return true;
    return false;
  }

  async function callClaudeRaw(s, systemPrompt, userPrompt, schema, fetchImpl, callOpts = {}) {
    const fallback = FALLBACK_MODELS.has(s.model);
    const useCache = shouldUseClaudeCache(s, userPrompt, callOpts);
    const systemField = useCache
      ? (callOpts.sharedContext
        ? [
            { type: 'text', text: systemPrompt },
            { type: 'text', text: String(callOpts.sharedContext), cache_control: { type: 'ephemeral' } }
          ]
        : [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }])
      : systemPrompt;

    const images = Array.isArray(callOpts.images) ? callOpts.images : [];
    const userContent = images.length
      ? [
          ...images.map(img => ({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mediaType || img.mimeType || 'image/png',
              data: img.data
            }
          })),
          { type: 'text', text: userPrompt }
        ]
      : userPrompt;

    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {})
      },
      body: JSON.stringify({
        model: s.model,
        max_tokens: 16000,
        ...(fallback ? { fallbacks: 'default' } : {}),
        system: systemField,
        output_config: { effort: s.effort, format: { type: 'json_schema', schema } },
        messages: [{ role: 'user', content: userContent }]
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error?.message || res.statusText;
      if (/credit balance/i.test(msg)) throw new Error('Tài khoản API Claude hết credit (gói Pro không dùng cho API). Nạp tại console.anthropic.com -> Plans & Billing.');
      if (res.status === 401) throw new Error('API key Claude không hợp lệ (401). Tạo key mới ở console.anthropic.com.');
      throw Object.assign(new Error(`Claude ${res.status}: ${msg}`), { status: res.status });
    }
    if (data.stop_reason === 'refusal') throw new Error('Claude từ chối trả lời câu này.');
    if (data.stop_reason === 'max_tokens') throw new Error('Câu trả lời bị cắt (max_tokens).');
    const text = (data.content || []).find(b => b.type === 'text')?.text;
    if (!text) throw new Error('Claude không trả về nội dung.');
    return JSON.parse(text);
  }

  // Gemini dùng tập con OpenAPI cho responseSchema: kiểu viết hoa, không có additionalProperties.
  function geminiSchema(node) {
    if (Array.isArray(node)) return node.map(geminiSchema);
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'additionalProperties') continue;
      out[k] = k === 'type' ? String(v).toUpperCase() : k === 'enum' ? [...new Set(v)] : k === 'required' ? v : geminiSchema(v);
    }
    if (out.enum) out.format = 'enum';
    return out;
  }
  function geminiThinking(model, effort) {
    if (/gemini-2\.5/.test(model)) return { thinkingBudget: { low: 512, medium: 2048, high: 8192, xhigh: 16384, max: -1 }[effort] ?? -1 };
    if (/gemini-3/.test(model)) return { thinkingLevel: effort === 'low' ? 'low' : 'high' };
    return null;
  }
  async function callGeminiRaw(s, systemPrompt, userPrompt, schema, fetchImpl, callOpts = {}) {
    const thinking = geminiThinking(s.geminiModel, s.effort);
    const images = Array.isArray(callOpts.images) ? callOpts.images : [];
    const userParts = images.length
      ? [
          ...images.map(img => ({
            inlineData: {
              mimeType: img.mimeType || img.mediaType || 'image/png',
              data: img.data
            }
          })),
          { text: userPrompt }
        ]
      : [{ text: userPrompt }];

    const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': s.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: userParts }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: geminiSchema(schema), ...(thinking ? { thinkingConfig: thinking } : {}) }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error?.message || res.statusText;
      if (res.status === 400 && /API key/i.test(msg) || res.status === 403) throw new Error(`API key Gemini không hợp lệ hoặc chưa bật Gemini API (${res.status}). Tạo key ở aistudio.google.com/apikey.`);
      throw Object.assign(new Error(`Gemini ${res.status}: ${msg}`), { status: res.status });
    }
    const cand = data.candidates?.[0];
    if (!cand) throw new Error(data.promptFeedback?.blockReason ? `Gemini chặn câu hỏi (${data.promptFeedback.blockReason}).` : 'Gemini không trả về nội dung.');
    if (cand.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(cand.finishReason)) throw new Error(`Gemini dừng giữa chừng (${cand.finishReason}).`);
    const text = (cand.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('');
    if (!text) throw new Error('Gemini không trả về nội dung.');
    return JSON.parse(text);
  }

  // ---------- (v3.0 #1) OpenAI-Compatible / Local Provider (Ollama / LM Studio / OpenRouter) ----------
  function parseStructuredJson(raw) {
    if (raw && typeof raw === 'object') return raw;
    const stripped = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!stripped) throw new Error('OpenAI / Ollama không trả về nội dung JSON.');
    try { return JSON.parse(stripped); } catch {}
    const fence = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence && fence[1]) {
      try { return JSON.parse(fence[1].trim()); } catch {}
    }
    const start = stripped.indexOf('{');
    if (start >= 0) {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = start; i < stripped.length; i++) {
        const ch = stripped[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
        } else {
          if (ch === '"') inStr = true;
          else if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              try { return JSON.parse(stripped.slice(start, i + 1)); } catch {}
              break;
            }
          }
        }
      }
    }
    throw new Error('OpenAI / Ollama trả về JSON không hợp lệ.');
  }

  function extractOpenAIText(data) {
    const choice = data?.choices?.[0];
    const msg = choice?.message;
    if (msg?.refusal) throw new Error('OpenAI / Ollama từ chối trả lời câu này.');
    const content = msg?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .filter(p => p && (p.type === 'text' || typeof p.text === 'string'))
        .map(p => p.text || '')
        .join('');
    }
    return '';
  }

  function openAIEndpoint(baseUrl) {
    const base = String(baseUrl || DEFAULTS.customBaseUrl).trim().replace(/\/+$/, '');
    if (!base) return `${DEFAULTS.customBaseUrl}/chat/completions`;
    if (/\/chat\/completions$/i.test(base)) return base;
    return `${base}/chat/completions`;
  }

  function openAIUserContent(userPrompt, images) {
    if (!Array.isArray(images) || !images.length) return userPrompt;
    return [
      ...images.map(img => ({
        type: 'image_url',
        image_url: {
          url: img.dataUrl || `data:${img.mediaType || img.mimeType || 'image/png'};base64,${img.data}`
        }
      })),
      { type: 'text', text: userPrompt }
    ];
  }

  async function callOpenAICompatRaw(s, systemPrompt, userPrompt, schema, fetchImpl = root.fetch.bind(root), imagesOrOpts = {}) {
    const opts = Array.isArray(imagesOrOpts) ? { images: imagesOrOpts } : (imagesOrOpts || {});
    const images = Array.isArray(opts.images) ? opts.images : [];
    const endpoint = openAIEndpoint(s.customBaseUrl);
    const headers = { 'content-type': 'application/json' };
    const apiKey = String(s.customApiKey || '').trim();
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    const messages = Array.isArray(opts.messages)
      ? opts.messages
      : [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: openAIUserContent(userPrompt, images) }
        ];

    const buildBody = useJsonObjectFallback => {
      const payload = {
        model: s.customModel || DEFAULTS.customModel,
        temperature: typeof opts.temperature === 'number' ? opts.temperature : (schema ? 0.2 : 0.4),
        messages: useJsonObjectFallback && schema
          ? [
              { role: 'system', content: `${systemPrompt || ''}\nTrả về duy nhất đối tượng JSON hợp lệ khớp lược đồ: ${JSON.stringify(schema)}`.trim() },
              ...messages.filter(m => m.role !== 'system')
            ]
          : messages
      };
      if (schema) {
        payload.response_format = useJsonObjectFallback
          ? { type: 'json_object' }
          : {
              type: 'json_schema',
              json_schema: {
                name: 'quizmaster_response',
                strict: true,
                schema
              }
            };
      }
      return payload;
    };

    let res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildBody(false))
    });
    let data = await res.json().catch(() => ({}));

    // Mot so may chu tuong thich OpenAI cu chi ho tro json_object thay vi json_schema
    if (!res.ok && res.status === 400 && schema && /response_format|json_schema/i.test(String(data?.error?.message || ''))) {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(true))
      });
      data = await res.json().catch(() => ({}));
    }

    if (!res.ok) {
      const msg = data?.error?.message || res.statusText || 'Lỗi không xác định';
      if (res.status === 401 || res.status === 403) {
        throw new Error(`API key OpenAI / Ollama không hợp lệ hoặc bị từ chối (${res.status}).`);
      }
      throw Object.assign(new Error(`OpenAI / Ollama ${res.status}: ${msg}`), { status: res.status });
    }

    const rawText = extractOpenAIText(data);
    if (!rawText) throw new Error('OpenAI / Ollama không trả về nội dung.');
    if (!schema) return rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    return parseStructuredJson(rawText);
  }

  // ---------- (v3.0 #2) Self-Consistency Consensus Voting ----------
  function canonicalizeAnswer(q, value) {
    if (root.QuizVerifier?.canonicalAnswer) return root.QuizVerifier.canonicalAnswer(q, value);
    if (!value || typeof value !== 'object') return null;
    const norm = v => (root.QuizCore ? root.QuizCore.normalize(v) : String(v || '').trim().toLowerCase().replace(/\s+/g, ' '));
    const type = q ? typeOf(q) : (value.pairs ? 'match' : value.order ? 'sequences' : value.blanks ? 'fill' : 'multiplechoice');
    if (type === 'match') {
      const colA = q?.matchData?.colA || [];
      const colB = q?.matchData?.colB || [];
      const pairs = (value.pairs || []).map(p => {
        const aText = p.colA || colA.find(x => String(x.key).toLowerCase() === String(p.a).toLowerCase())?.text || String(p.a || '');
        const bText = p.colB || colB.find(x => String(x.key).toLowerCase() === String(p.b).toLowerCase())?.text || String(p.b || '');
        return `${norm(aText)}=>${norm(bText)}`;
      }).filter(s => s !== '=>').sort();
      return pairs.length ? `match:${pairs.join('|')}` : null;
    }
    if (type === 'sequences') {
      const order = (value.order || []).map(norm).filter(Boolean);
      return order.length ? `seq:${order.join('>')}` : null;
    }
    if (type === 'fill') {
      const blanks = (value.blanks || []).map(norm).filter(Boolean);
      return blanks.length ? `fill:${blanks.join('|')}` : null;
    }
    const choices = [...new Set((value.choices || []).map(norm).filter(Boolean))].sort();
    return choices.length ? `mc:${choices.join('|')}` : null;
  }

  const CONSENSUS_FRAMINGS = [
    { name: 'direct', suffix: '' },
    { name: 'analytical', suffix: '\n\nHãy đối chiếu từng phương án với định nghĩa giáo trình, kiểm tra kỹ bẫy phủ định và đơn vị bit/Byte trước khi kết luận.' },
    { name: 'elimination', suffix: '\n\nHãy suy luận độc lập từ nguyên lý gốc và loại trừ từng phương án sai để xác nhận đáp án chính xác nhất.' }
  ];

  async function askConsensus(settings, q, optsOrFn = {}) {
    const isFn = typeof optsOrFn === 'function';
    const opts = isFn ? {} : (optsOrFn || {});
    const fetchImpl = isFn ? optsOrFn : (opts.fetch || root.fetch.bind(root));
    const eliminated = opts.eliminated || [];
    const s = { ...DEFAULTS, ...(settings || {}) };
    const providers = getConfiguredProviders(s);
    if (!providers.length) throw new Error(`Chưa nhập API key ${providerName(s)}.`);
    if (!answerable(q)) throw new Error(`Câu này chưa đủ lựa chọn/cột/bước để hỏi ${providerName(s)}.`);

    const runs = Math.min(3, Math.max(2, Math.floor(Number(opts.runs || 3)) || 3));
    const rag = resolveSyllabusForQuestion(q, opts);
    const images = await resolveQuestionImages(q, {
      images: opts.images,
      getImage: opts.getImage,
      imageFetch: opts.imageFetch,
      fetch: opts.imageFetch || fetchImpl,
      includeImages: opts.includeImages,
      vision: opts.vision,
      maxImages: opts.maxImages,
      useDb: opts.useDb,
      allowFetch: opts.allowImageFetch
    });

    const basePrompt = promptFor(q, eliminated, { syllabusText: rag.text });
    const schema = schemaFor(q, eliminated);
    const distinctCount = new Set(Array.from({ length: runs }, (_, i) => providers[i % providers.length])).size;

    const settled = await Promise.allSettled(
      Array.from({ length: runs }, (_, i) => {
        const provider = providers[i % providers.length];
        const runSettings = { ...s, provider };
        const framing = CONSENSUS_FRAMINGS[i % CONSENSUS_FRAMINGS.length];
        const useFraming = distinctCount < runs || i > 0;
        const userPrompt = useFraming && framing.suffix ? `${basePrompt}${framing.suffix}` : basePrompt;
        const temp = provider === 'openai_compat' ? [0.1, 0.35, 0.6][i % 3] : undefined;
        return callStructured(runSettings, SYSTEM, userPrompt, schema, fetchImpl, {
          images,
          syllabusContext: rag.text,
          promptCaching: opts.promptCaching,
          cachePrompt: opts.cachePrompt,
          sharedContext: opts.sharedContext,
          temperature: temp
        }).then(value => ({
          run: i + 1,
          by: provider,
          model: modelOf(runSettings),
          framing: framing.name,
          value,
          canonical: canonicalizeAnswer(q, value)
        }));
      })
    );

    const votes = [];
    const validVotes = [];
    let firstError = null;
    for (let i = 0; i < settled.length; i++) {
      const item = settled[i];
      if (item.status === 'fulfilled') {
        votes.push(item.value);
        validVotes.push(item.value);
      } else {
        if (!firstError) firstError = item.reason;
        const provider = providers[i % providers.length];
        const runSettings = { ...s, provider };
        votes.push({
          run: i + 1,
          by: provider,
          model: modelOf(runSettings),
          framing: CONSENSUS_FRAMINGS[i % CONSENSUS_FRAMINGS.length].name,
          value: null,
          canonical: null,
          error: String(item.reason?.message || item.reason || 'Lỗi không xác định')
        });
      }
    }

    if (!validVotes.length) throw firstError || new Error('Tất cả lượt bỏ phiếu AI đều thất bại.');

    const tally = new Map();
    for (const v of validVotes) {
      const key = v.canonical || JSON.stringify(v.value);
      if (!tally.has(key)) {
        tally.set(key, { key, count: 0, firstVote: v, providers: new Set() });
      }
      const bucket = tally.get(key);
      bucket.count++;
      bucket.providers.add(v.by);
    }

    const buckets = [...tally.values()];
    const mathMatchScore = bucket => {
      if (!root.QuizVerifier?.verifyMath) return 0;
      const m = root.QuizVerifier.verifyMath(q, bucket.firstVote.value);
      return m?.matchesDraft === true ? 1 : 0;
    };
    buckets.sort((a, b) =>
      (b.count - a.count)
      || (mathMatchScore(b) - mathMatchScore(a))
      || (b.providers.size - a.providers.size)
      || (a.firstVote.run - b.firstVote.run)
    );

    const winner = buckets[0];
    const agreementPct = Math.round((winner.count / validVotes.length) * 100);
    const out = {
      value: winner.firstVote.value,
      by: winner.firstVote.by,
      model: winner.firstVote.model,
      effort: s.effort,
      at: new Date().toISOString(),
      consensus: true,
      runs,
      validRuns: validVotes.length,
      majorityCount: winner.count,
      agreementPct,
      multiProvider: new Set(validVotes.map(v => v.by)).size > 1,
      votes
    };
    if (rag.citations.length) out.citations = rag.citations;
    if (images.length) out.imageCount = images.length;
    return out;
  }

  // ---------- (v3.0 #3) Distractor Refutation ----------
  async function explainDistractors(settings, q, draft, optsOrFn = {}) {
    const isFn = typeof optsOrFn === 'function';
    const opts = isFn ? {} : (optsOrFn || {});
    const fetchImpl = isFn ? optsOrFn : (opts.fetch || root.fetch.bind(root));
    const s = { ...DEFAULTS, ...(settings || {}) };
    if (!hasKey(s)) throw new Error(`Chưa nhập API key ${providerName(s)}.`);
    if (!q || !q.question) throw new Error('Thiếu nội dung câu hỏi để phân tích phương án gây nhiễu.');

    const rag = resolveSyllabusForQuestion(q, opts);
    const images = await resolveQuestionImages(q, {
      images: opts.images,
      getImage: opts.getImage,
      imageFetch: opts.imageFetch,
      fetch: opts.imageFetch || fetchImpl,
      includeImages: opts.includeImages,
      vision: opts.vision,
      maxImages: opts.maxImages,
      useDb: opts.useDb,
      allowFetch: opts.allowImageFetch
    });

    const draftVal = draft?.value || draft || (root.QuizCore?.answerValueOf ? root.QuizCore.answerValueOf(q) : null);
    const chosenPreview = formatValueForPrompt(q, draftVal);
    const norm = v => (root.QuizCore ? root.QuizCore.normalize(v) : String(v || '').trim().toLowerCase());
    const chosenSet = new Set((draftVal?.choices || []).map(norm));
    const alternativeOpts = typeOf(q) === 'multiplechoice'
      ? (q.options || []).filter(o => !chosenSet.has(norm(o)))
      : [];

    const sysPrompt = 'Bạn là giảng viên môn Truyền thông đa phương tiện. Hãy giải thích súc tích vì sao đáp án đã chọn là đúng và bác bỏ rõ ràng từng phương án gây nhiễu còn lại dựa trên giáo trình. Trả về đúng định dạng JSON.';
    const userPrompt = [
      promptFor(q, opts.eliminated || [], { syllabusText: rag.text }),
      '',
      `ĐÁP ÁN ĐÃ CHỌN: ${chosenPreview || '(chưa xác định)'}`,
      alternativeOpts.length
        ? `CÁC PHƯƠNG ÁN GÂY NHIỄU CẦN BÁC BỎ:\n${alternativeOpts.map(o => `- ${o}`).join('\n')}`
        : 'Hãy chỉ ra các lỗi/phương án gây nhiễu thường gặp nhất cho dạng câu này.',
      '',
      'Yêu cầu đầu ra JSON:',
      '- correctReason: giải thích ngắn gọn tối đa 2 câu vì sao đáp án đã chọn chính xác.',
      '- distractors: mảng gồm các phần tử { option, whyWrong } giải thích ngắn gọn vì sao từng phương án còn lại sai.',
      '- citation: tên bài và trang slide giáo trình căn cứ (vd "03. Tín hiệu - Trang 42", hoặc "Kiến thức chuyên môn").'
    ].join('\n');

    const dSchema = obj({
      correctReason: { type: 'string' },
      distractors: list(alternativeOpts.length, obj({
        option: { type: 'string' },
        whyWrong: { type: 'string' }
      })),
      citation: { type: 'string' }
    });

    const res = await callStructured(s, sysPrompt, userPrompt, dSchema, fetchImpl, {
      images,
      syllabusContext: rag.text,
      promptCaching: opts.promptCaching,
      cachePrompt: opts.cachePrompt,
      sharedContext: opts.sharedContext
    });

    const out = {
      correctReason: String(res?.correctReason || '').trim(),
      distractors: Array.isArray(res?.distractors)
        ? res.distractors
            .filter(d => d && (d.option || d.whyWrong))
            .map(d => ({
              option: String(d.option || '').trim(),
              whyWrong: String(d.whyWrong || '').trim()
            }))
        : [],
      citation: String(res?.citation || '').trim(),
      by: s.provider,
      model: modelOf(s),
      at: new Date().toISOString()
    };
    if (rag.citations.length) out.citations = rag.citations;
    if (images.length) out.imageCount = images.length;
    return out;
  }

  // ---------- (v3.0 #4) Semantic Neighbor Finder (TF-IDF + Vietnamese 2-gram Cosine) ----------
  const questionSimIndexCache = new WeakMap();

  function keyOfQuestion(q) {
    if (!q || typeof q !== 'object') return '';
    if (!q.sourceUrl && q.questionId) return `id:${q.questionId}`;
    if (root.QuizCore?.keyOf) return root.QuizCore.keyOf(q);
    if (q.key) return String(q.key);
    if (q.questionId) return `id:${q.questionId}`;
    return `${typeOf(q) || 'multiplechoice'}:${foldText(q.question || '')}`;
  }

  function topicOfQuestion(q) {
    if (!q || typeof q !== 'object') return '';
    const raw = q.learningBit || q.topic || '';
    if (root.QuizCore?.cleanTopic) return root.QuizCore.cleanTopic(raw);
    return String(raw).trim();
  }

  function addQuestionFeatures(q, addFeature) {
    const stem = typeof q === 'string' ? q : String(q?.question || '');
    const stemRaw = rawTokenize(stem);
    const stemLen = stemRaw.length;
    for (let i = 0; i < stemLen; i++) {
      const t = stemRaw[i];
      if (!VI_STOPWORDS.has(t)) addFeature(t, 1.0);
      if (i + 1 < stemLen) addFeature(`2:${t} ${stemRaw[i + 1]}`, 1.35);
    }

    if (typeof q === 'object' && q) {
      let extraText = '';
      if (Array.isArray(q.options) && q.options.length) extraText += q.options.join(' ');
      const st = steps(q);
      if (st.length) extraText += ' ' + st.join(' ');
      if (q.matchData) {
        const cols = [...(q.matchData.colA || []), ...(q.matchData.colB || [])];
        if (cols.length) extraText += ' ' + cols.map(x => x?.text || '').join(' ');
      }
      if (extraText) {
        const extRaw = rawTokenize(extraText);
        for (let i = 0; i < extRaw.length; i++) {
          const t = extRaw[i];
          if (!VI_STOPWORDS.has(t)) addFeature(t, 0.45);
        }
      }
    }

    if (stemLen) {
      const joined = stemRaw.join(' ');
      SYNONYM_REGEX.lastIndex = 0;
      let m;
      while ((m = SYNONYM_REGEX.exec(joined)) !== null) {
        const gIdx = SYNONYM_PHRASE_TO_GROUP.get(m[0]);
        if (gIdx !== undefined) addFeature(`s:${gIdx}`, 1.25);
      }
    }
  }

  function buildQuestionSimIndex(arr) {
    const n = arr.length;
    const sig = n ? `${n}:${keyOfQuestion(arr[0])}:${keyOfQuestion(arr[n - 1])}` : '0';
    const cached = questionSimIndexCache.get(arr);
    if (cached && cached.sig === sig) return cached;

    const vocab = new Map();
    const df = [];
    const seen = [];
    const pos = [];
    const entries = [];
    const seenKeys = new Set();
    let stamp = 0;

    for (let i = 0; i < n; i++) {
      const q = arr[i];
      if (!q || typeof q !== 'object' || !q.question) continue;
      const key = keyOfQuestion(q);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);

      stamp++;
      const ids = [];
      const vals = [];
      addQuestionFeatures(q, (feat, w) => {
        let id = vocab.get(feat);
        if (id === undefined) {
          id = df.length;
          vocab.set(feat, id);
          df.push(0);
          seen.push(0);
          pos.push(0);
        }
        if (seen[id] !== stamp) {
          seen[id] = stamp;
          pos[id] = ids.length;
          ids.push(id);
          vals.push(w);
          df[id]++;
        } else {
          vals[pos[id]] += w;
        }
      });

      if (!ids.length) continue;
      entries.push({ q, key, ids, vals, norm: 0 });
    }

    const totalDocs = entries.length || 1;
    const vocabSize = df.length;
    const idf = new Float64Array(vocabSize);
    for (let f = 0; f < vocabSize; f++) {
      idf[f] = Math.log(1 + (totalDocs + 1) / (df[f] + 1));
    }

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const ids = e.ids;
      const vals = e.vals;
      let sq = 0;
      for (let j = 0; j < ids.length; j++) {
        const w = (1 + Math.log(vals[j])) * idf[ids[j]];
        vals[j] = w;
        sq += w * w;
      }
      e.norm = Math.sqrt(sq);
    }

    const index = { sig, entries, vocab, idf, totalDocs, denseScratch: new Float64Array(vocabSize) };
    questionSimIndexCache.set(arr, index);
    return index;
  }

  function findSimilarQuestions(targetQ, allQuestions, topK = 3) {
    const k = Math.max(0, Math.floor(Number(topK ?? 3) || 0));
    if (!targetQ || k <= 0) return [];
    const arr = Array.isArray(allQuestions)
      ? allQuestions
      : (allQuestions && typeof allQuestions === 'object' ? Object.values(allQuestions) : []);
    if (!arr.length) return [];

    const index = buildQuestionSimIndex(arr);
    if (!index.entries.length) return [];

    const targetKey = typeof targetQ === 'object' ? keyOfQuestion(targetQ) : '';
    const targetNormText = targetKey ? '' : foldText(typeof targetQ === 'string' ? targetQ : (targetQ.question || ''));
    const targetTf = new Map();
    addQuestionFeatures(targetQ, (feat, w) => targetTf.set(feat, (targetTf.get(feat) || 0) + w));
    if (!targetTf.size) return [];

    const fallbackIdf = Math.log(1 + (index.totalDocs + 1));
    const qDense = index.denseScratch;
    const touchedIds = [];
    let targetSq = 0;
    for (const [feat, val] of targetTf.entries()) {
      const id = index.vocab.get(feat);
      const w = (1 + Math.log(val)) * (id !== undefined ? index.idf[id] : fallbackIdf);
      targetSq += w * w;
      if (id !== undefined) {
        qDense[id] = w;
        touchedIds.push(id);
      }
    }
    const targetNorm = Math.sqrt(targetSq);
    if (!targetNorm || !touchedIds.length) {
      for (let i = 0; i < touchedIds.length; i++) qDense[touchedIds[i]] = 0;
      return [];
    }

    const top = [];
    const entries = index.entries;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.q === targetQ || (targetKey && e.key === targetKey)) continue;
      if (!targetKey && targetNormText && foldText(e.q.question) === targetNormText) continue;
      if (!e.norm) continue;

      const ids = e.ids;
      const vals = e.vals;
      let dot = 0;
      for (let j = 0; j < ids.length; j++) {
        const qw = qDense[ids[j]];
        if (qw !== 0) dot += qw * vals[j];
      }
      if (dot <= 0) continue;
      const sim = dot / (targetNorm * e.norm);
      if (top.length < k || sim > top[top.length - 1].sim) {
        top.push({ e, sim });
        top.sort((a, b) => b.sim - a.sim);
        if (top.length > k) top.pop();
      }
    }

    for (let i = 0; i < touchedIds.length; i++) qDense[touchedIds[i]] = 0;

    return top.map(({ e, sim }) => ({
      key: e.key,
      question: String(e.q.question),
      score: Number(sim.toFixed(4)),
      topic: topicOfQuestion(e.q),
      type: typeOf(e.q) || 'multiplechoice'
    }));
  }

  // ---------- (v3.0 #5) Per-Question Contextual Mini Tutor ----------
  function normalizeChatHistory(history) {
    if (!Array.isArray(history)) return [];
    const cleaned = [];
    for (const turn of history.slice(-12)) {
      if (!turn || typeof turn !== 'object') continue;
      const role = turn.role === 'assistant' || turn.role === 'model' ? 'assistant' : 'user';
      const text = String(turn.content ?? turn.text ?? '').trim();
      if (!text) continue;
      if (!cleaned.length && role === 'assistant') continue;
      if (cleaned.length && cleaned[cleaned.length - 1].role === role) {
        cleaned[cleaned.length - 1].text += `\n${text}`;
      } else {
        cleaned.push({ role, text });
      }
    }
    return cleaned;
  }

  async function callClaudeChatRaw(s, systemPrompt, history, userMessage, images, fetchImpl, callOpts = {}) {
    const fallback = FALLBACK_MODELS.has(s.model);
    const useCache = shouldUseClaudeCache(s, systemPrompt, { ...callOpts, syllabusContext: systemPrompt });
    const systemField = useCache
      ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }]
      : systemPrompt;

    const currentContent = images.length
      ? [
          ...images.map(img => ({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mediaType || img.mimeType || 'image/png',
              data: img.data
            }
          })),
          { type: 'text', text: userMessage }
        ]
      : userMessage;

    const messages = history.map(m => ({ role: m.role, content: m.text }));
    if (messages.length && messages[messages.length - 1].role === 'user') {
      const prev = messages.pop();
      messages.push({
        role: 'user',
        content: typeof currentContent === 'string'
          ? `${prev.content}\n${currentContent}`
          : [{ type: 'text', text: prev.content }, ...currentContent]
      });
    } else {
      messages.push({ role: 'user', content: currentContent });
    }

    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {})
      },
      body: JSON.stringify({
        model: s.model,
        max_tokens: 4096,
        ...(fallback ? { fallbacks: 'default' } : {}),
        system: systemField,
        messages
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error?.message || res.statusText;
      if (/credit balance/i.test(msg)) throw new Error('Tài khoản API Claude hết credit (gói Pro không dùng cho API). Nạp tại console.anthropic.com -> Plans & Billing.');
      if (res.status === 401) throw new Error('API key Claude không hợp lệ (401). Tạo key mới ở console.anthropic.com.');
      throw Object.assign(new Error(`Claude ${res.status}: ${msg}`), { status: res.status });
    }
    if (data.stop_reason === 'refusal') throw new Error('Claude từ chối trả lời câu này.');
    const text = (data.content || []).filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n').trim();
    if (!text) throw new Error('Claude không trả về nội dung.');
    return text;
  }

  async function callGeminiChatRaw(s, systemPrompt, history, userMessage, images, fetchImpl) {
    const thinking = geminiThinking(s.geminiModel, s.effort);
    const currentParts = images.length
      ? [
          ...images.map(img => ({
            inlineData: {
              mimeType: img.mimeType || img.mediaType || 'image/png',
              data: img.data
            }
          })),
          { text: userMessage }
        ]
      : [{ text: userMessage }];

    const contents = [
      ...history.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
      { role: 'user', parts: currentParts }
    ];

    const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': s.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { ...(thinking ? { thinkingConfig: thinking } : {}) }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error?.message || res.statusText;
      if (res.status === 400 && /API key/i.test(msg) || res.status === 403) throw new Error(`API key Gemini không hợp lệ hoặc chưa bật Gemini API (${res.status}). Tạo key ở aistudio.google.com/apikey.`);
      throw Object.assign(new Error(`Gemini ${res.status}: ${msg}`), { status: res.status });
    }
    const cand = data.candidates?.[0];
    if (!cand) throw new Error(data.promptFeedback?.blockReason ? `Gemini chặn câu hỏi (${data.promptFeedback.blockReason}).` : 'Gemini không trả về nội dung.');
    const text = (cand.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('').trim();
    if (!text) throw new Error('Gemini không trả về nội dung.');
    return text;
  }

  async function callChatProvider(s, systemPrompt, history, userMessage, images, fetchImpl, callOpts = {}) {
    for (let attempt = 0; ; attempt++) {
      try {
        if (s.provider === 'gemini') {
          return await callGeminiChatRaw(s, systemPrompt, history, userMessage, images, fetchImpl);
        }
        if (s.provider === 'openai_compat') {
          const messages = [
            { role: 'system', content: systemPrompt },
            ...history.map(m => ({ role: m.role, content: m.text })),
            { role: 'user', content: openAIUserContent(userMessage, images) }
          ];
          return await callOpenAICompatRaw(s, systemPrompt, userMessage, null, fetchImpl, { messages, images });
        }
        return await callClaudeChatRaw(s, systemPrompt, history, userMessage, images, fetchImpl, callOpts);
      } catch (err) {
        if (BUSY.has(err.status) && attempt < RETRY_MS.length) { await sleep(RETRY_MS[attempt]); continue; }
        if (BUSY.has(err.status)) throw Object.assign(new Error(`${providerName(s)} đang quá tải (${err.status}) sau ${RETRY_MS.length + 1} lần thử. Đợi vài phút hoặc chọn model khác.`), { status: err.status });
        if (err instanceof TypeError && /fetch/i.test(err.message)) throw new Error(`Không kết nối được ${providerName(s)} (Failed to fetch). Kiểm tra mạng hoặc tải lại extension.`);
        throw err;
      }
    }
  }

  async function chatQuestion(settings, q, history = [], userMessage = '', optsOrFn = {}) {
    const isFn = typeof optsOrFn === 'function';
    const opts = isFn ? {} : (optsOrFn || {});
    const fetchImpl = isFn ? optsOrFn : (opts.fetch || root.fetch.bind(root));
    const s = { ...DEFAULTS, ...(settings || {}) };
    if (!hasKey(s)) throw new Error(`Chưa nhập API key ${providerName(s)}.`);
    const msg = String(userMessage || '').trim();
    if (!msg) throw new Error('Vui lòng nhập câu hỏi cho gia sư AI.');

    const cleanHistory = normalizeChatHistory(history);
    const ragQuery = q && typeof q === 'object'
      ? { ...q, question: `${q.question || ''} ${msg}`.trim() }
      : msg;
    const rag = resolveSyllabusForQuestion(ragQuery, opts);

    // Chi dinh kem anh Vision o luot dau tien (hoac khi bat alwaysAttachImages)
    const shouldAttachImages = cleanHistory.length === 0 || opts.alwaysAttachImages === true;
    const images = shouldAttachImages && q && typeof q === 'object'
      ? await resolveQuestionImages(q, {
          images: opts.images,
          getImage: opts.getImage,
          imageFetch: opts.imageFetch,
          fetch: opts.imageFetch || fetchImpl,
          includeImages: opts.includeImages,
          vision: opts.vision,
          maxImages: opts.maxImages,
          useDb: opts.useDb,
          allowFetch: opts.allowImageFetch
        })
      : [];

    const draftObj = opts.draft ?? q?._draft ?? null;
    const draftVal = draftObj?.value || draftObj || (q && root.QuizCore?.answerValueOf ? root.QuizCore.answerValueOf(q) : null);
    const draftPreview = q && draftVal ? formatValueForPrompt(q, draftVal) : '';
    const mathCheck = q && root.QuizVerifier?.verifyMath ? root.QuizVerifier.verifyMath(q, draftVal) : null;

    const systemLines = [
      'Bạn là gia sư ôn tập môn Truyền thông đa phương tiện (tiếng Việt). Trả lời súc tích, chính xác, bám sát giáo trình và công thức xác định bên dưới. Khi trích dẫn bài giảng, nêu rõ tên tài liệu và trang slide.'
    ];
    if (q && typeof q === 'object' && q.question) {
      systemLines.push('', 'NGỮ CẢNH CÂU HỎI HIỆN TẠI:', promptFor(q, opts.eliminated || [], { syllabusText: rag.text }));
    } else if (rag.text) {
      systemLines.push('', 'Trích đoạn giáo trình môn học liên quan:', rag.text);
    }
    if (draftPreview) systemLines.push(`Đáp án hiện tại trong Kho: ${draftPreview}`);
    if (mathCheck) systemLines.push(`Đối chiếu công thức xác định: ${mathCheck.formula} = ${mathCheck.display}${mathCheck.matchesDraft === true ? ' (khớp đáp án)' : mathCheck.matchesDraft === false ? ' (lệch đáp án!)' : ''}`);

    const tutorSystem = systemLines.join('\n');
    const reply = await callChatProvider(s, tutorSystem, cleanHistory, msg, images, fetchImpl, {
      promptCaching: opts.promptCaching,
      cachePrompt: opts.cachePrompt
    });

    const out = {
      reply: String(reply || '').trim(),
      citations: rag.citations,
      by: s.provider,
      model: modelOf(s),
      at: new Date().toISOString()
    };
    if (images.length) out.imageCount = images.length;
    return out;
  }

  // ---------- (#25) Token & Cost Estimator ----------
  function pricingFor(provider, model, settings = {}) {
    if (provider === 'openai_compat') {
      if (isLocalBaseUrl(settings.customBaseUrl)) return [0, 0];
      if (MODEL_PRICING[model]) return MODEL_PRICING[model];
      const m = String(model || '').toLowerCase();
      if (/gpt-4o-mini|mini|flash|haiku|small|7b|8b|14b/.test(m)) return [0.15, 0.6];
      if (/gpt-4o|gpt-4\.1|sonnet|pro/.test(m)) return [2.5, 10.0];
      return [0.5, 1.5];
    }
    if (MODEL_PRICING[model]) return MODEL_PRICING[model];
    const m = String(model || '').toLowerCase();
    if (provider === 'gemini') {
      if (/lite/.test(m)) return [0.1, 0.4];
      if (/pro/.test(m)) return [1.25, 10.0];
      return [0.3, 2.5];
    }
    if (/opus/.test(m)) return [5.0, 25.0];
    if (/haiku/.test(m)) return [0.8, 4.0];
    return [3.0, 15.0];
  }

  function countQuestionImages(q) {
    if (!q || typeof q !== 'object') return 0;
    const preArr = Array.isArray(q._imageDataUrls)
      ? q._imageDataUrls.length
      : (q._imageDataUrls && typeof q._imageDataUrls === 'object' ? Object.keys(q._imageDataUrls).length : 0);
    const imgDataArr = Array.isArray(q.imageDataUrls)
      ? q.imageDataUrls.length
      : (q.imageDataUrls && typeof q.imageDataUrls === 'object' ? Object.keys(q.imageDataUrls).length : 0);
    const urls = new Set([
      ...(Array.isArray(q.images) ? q.images : []),
      ...(q.imageUrl ? [q.imageUrl] : [])
    ].filter(Boolean));
    return Math.min(MAX_IMAGES, Math.max(preArr, imgDataArr, urls.size));
  }

  function estimateTokensFromText(text) {
    const str = String(text || '');
    if (!str) return 0;
    return Math.ceil(str.length / 3.2);
  }

  function estimateBatchCost(questions, settings = {}) {
    const items = Array.isArray(questions) ? questions : [];
    const s = { ...DEFAULTS, ...(settings || {}) };
    const provider = s.provider === 'gemini' ? 'gemini' : s.provider === 'openai_compat' ? 'openai_compat' : 'claude';
    const model = modelOf({ ...s, provider });
    const effort = s.effort || DEFAULTS.effort;
    const count = items.length;
    if (!count) {
      return { count: 0, estInputTokens: 0, estOutputTokens: 0, estUsd: 0, provider, model, imageCount: 0 };
    }

    const hasSyllabus = Boolean(
      (typeof root.QuizSyllabus?.getDocs === 'function' && root.QuizSyllabus.getDocs()?.length) ||
      (Array.isArray(root.DEFAULT_SYLLABUS_DOCS) && root.DEFAULT_SYLLABUS_DOCS.length)
    );
    const sysTokens = estimateTokensFromText(SYSTEM) + 80; // system + schema overhead
    const tokensPerImage = provider === 'gemini' ? 300 : provider === 'openai_compat' ? 765 : 1100;
    const effortOutBonus = { low: 120, medium: 350, high: 800, xhigh: 1500, max: 2200 }[effort] ?? 350;
    const verifyBonus = s.mode === 'verify' ? 140 : 0;

    let estInputTokens = 0;
    let estOutputTokens = 0;
    let imageCount = 0;

    for (const q of items) {
      const qChars = queryTextFromInput(q).length;
      const ragTokens = q?._syllabusContext
        ? estimateTokensFromText(q._syllabusContext)
        : (hasSyllabus ? 320 : 0);
      const qImgs = countQuestionImages(q);
      imageCount += qImgs;
      estInputTokens += sysTokens + Math.max(25, Math.ceil(qChars / 3.2)) + ragTokens + (qImgs * tokensPerImage);

      const t = typeOf(q || {});
      const baseOut = t === 'match' ? 100 : t === 'sequences' ? 85 : t === 'fill' ? 50 : 45;
      estOutputTokens += baseOut + effortOutBonus + verifyBonus;
    }

    const [inRate, outRate] = pricingFor(provider, model, s);
    // Ephemeral prompt caching tiet kiem ~90% chi phi phan system lap lai tu cau thu 2 tro di
    let billableInput = estInputTokens;
    if (provider === 'claude' && (s.promptCaching || s.cachePrompt) && count > 1) {
      const cachedSystemTokens = sysTokens * (count - 1);
      billableInput = Math.max(0, estInputTokens - Math.round(cachedSystemTokens * 0.9));
    }
    const rawUsd = (billableInput / 1e6) * inRate + (estOutputTokens / 1e6) * outRate;
    const estUsd = Number(rawUsd.toFixed(6));

    return { count, estInputTokens, estOutputTokens, estUsd, provider, model, imageCount };
  }

  // ---------- (#25) Adaptive Parallel Batch Queue ----------
  function extractStatusCode(err) {
    if (!err) return null;
    if (typeof err.status === 'number') return err.status;
    const m = String(err.message || err).match(/\b(400|401|403|404|408|429|500|502|503|504|529)\b/);
    return m ? Number(m[1]) : null;
  }

  function isRateLimitError(err) {
    const status = extractStatusCode(err);
    if (status === 429 || status === 529) return true;
    return /rate.?limit|too many requests|overloaded|quá tải \(?(429|529)\)?/i.test(String(err?.message || ''));
  }

  async function runBatch(items, workerFn, opts = {}) {
    const arr = Array.isArray(items) ? items : [];
    const provider = opts.provider || opts.settings?.provider || DEFAULTS.provider;
    const defaultConc = provider === 'gemini' ? 3 : 2;
    const maxConcurrency = Math.max(1, Math.floor(Number(opts.concurrency ?? opts.maxConcurrency ?? defaultConc) || defaultConc));
    const minConcurrency = Math.max(1, Math.min(maxConcurrency, Math.floor(Number(opts.minConcurrency ?? 1) || 1)));
    let currentConcurrency = Math.max(minConcurrency, Math.min(maxConcurrency, Math.floor(Number(opts.initialConcurrency ?? maxConcurrency) || maxConcurrency)));
    const initialConcurrency = currentConcurrency;
    const baseBackoffMs = Math.max(0, Number(opts.backoffMs ?? 2000));
    const maxBackoffMs = Math.max(baseBackoffMs, Number(opts.maxBackoffMs ?? 30000));
    const recoverAfter = Math.max(1, Math.floor(Number(opts.recoverAfter ?? 3) || 3));
    const paceMs = Math.max(0, Number(opts.paceMs ?? 0));
    const maxRetries = Math.max(0, Math.floor(Number(opts.maxRetries ?? 0) || 0));
    const waitFn = typeof opts.sleep === 'function' ? opts.sleep : sleep;
    const signal = opts.signal || null;
    const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    const isStopped = () => Boolean(signal?.aborted || (shouldStop && shouldStop()));

    const batchStart = Date.now();
    const results = [];
    const errors = [];

    if (!arr.length) {
      return {
        results,
        errors,
        stats: {
          completed: 0,
          failed: 0,
          total: 0,
          aborted: isStopped(),
          avgLatencyMs: 0,
          totalMs: 0,
          finalConcurrency: currentConcurrency,
          initialConcurrency,
          throttleEvents: 0
        }
      };
    }

    let nextIndex = 0;
    let inFlight = 0;
    let completed = 0;
    let failed = 0;
    let totalLatencyMs = 0;
    let consecutiveSuccesses = 0;
    let consecutiveThrottles = 0;
    let throttleEvents = 0;
    let pendingBackoffMs = 0;
    let launchedCount = 0;
    const retryQueue = [];

    const abortableSleep = ms => {
      if (ms <= 0 || isStopped()) return Promise.resolve();
      if (!signal) return Promise.resolve(waitFn(ms));
      return new Promise(resolve => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', done);
          resolve();
        };
        signal.addEventListener('abort', done, { once: true });
        Promise.resolve(waitFn(ms)).then(done, done);
      });
    };

    const hasWork = () => retryQueue.length > 0 || nextIndex < arr.length;
    const popWork = () => (retryQueue.length > 0 ? retryQueue.shift() : { index: nextIndex++, attempt: 0 });

    let wakeScheduler = null;
    const notify = () => {
      if (wakeScheduler) {
        const fn = wakeScheduler;
        wakeScheduler = null;
        fn();
      }
    };
    const waitForEvent = () => new Promise(resolve => { wakeScheduler = resolve; });
    const onAbort = () => notify();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      while (true) {
        if (isStopped()) {
          if (inFlight === 0) break;
          await waitForEvent();
          continue;
        }
        if (!hasWork()) {
          if (inFlight === 0) break;
          await waitForEvent();
          continue;
        }
        if (inFlight >= currentConcurrency) {
          await waitForEvent();
          continue;
        }
        if (pendingBackoffMs > 0) {
          const waitMs = pendingBackoffMs;
          pendingBackoffMs = 0;
          await abortableSleep(waitMs);
          continue;
        }
        if (paceMs > 0 && launchedCount > 0) {
          await abortableSleep(paceMs);
          if (isStopped() || !hasWork() || inFlight >= currentConcurrency || pendingBackoffMs > 0) continue;
        }

        const job = popWork();
        const idx = job.index;
        const item = arr[idx];
        const launchThrottleGen = throttleEvents;
        inFlight++;
        launchedCount++;

        (async () => {
          const t0 = Date.now();
          let ok = false;
          let resVal;
          let errVal = null;
          try {
            resVal = await workerFn(item, idx, { signal, concurrency: currentConcurrency, attempt: job.attempt });
            ok = true;
          } catch (err) {
            errVal = err;
          }
          const latencyMs = Math.max(0, Date.now() - t0);

          if (ok) {
            totalLatencyMs += latencyMs;
            completed++;
            results[idx] = resVal;
            if (launchThrottleGen === throttleEvents) {
              consecutiveThrottles = 0;
              consecutiveSuccesses++;
              if (currentConcurrency < maxConcurrency && consecutiveSuccesses >= recoverAfter) {
                currentConcurrency = Math.min(maxConcurrency, currentConcurrency + 1);
                consecutiveSuccesses = 0;
              }
            }
            if (onProgress) {
              try {
                onProgress({
                  completed,
                  failed,
                  total: arr.length,
                  processed: completed + failed,
                  inFlight: inFlight - 1,
                  concurrency: currentConcurrency,
                  index: idx,
                  item,
                  ok: true,
                  result: resVal,
                  error: null,
                  latencyMs,
                  avgLatencyMs: Math.round(totalLatencyMs / (completed + failed))
                });
              } catch {}
            }
          } else {
            const rateLimited = isRateLimitError(errVal);
            if (rateLimited) {
              throttleEvents++;
              consecutiveThrottles++;
              consecutiveSuccesses = 0;
              currentConcurrency = minConcurrency;
              const delay = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.min(consecutiveThrottles - 1, 4)));
              if (delay > 0) pendingBackoffMs = Math.max(pendingBackoffMs, delay);
              if (job.attempt < maxRetries && !isStopped()) {
                retryQueue.push({ index: idx, attempt: job.attempt + 1 });
                inFlight--;
                notify();
                return;
              }
            } else {
              consecutiveSuccesses = 0;
            }
            totalLatencyMs += latencyMs;
            failed++;
            errors.push({
              index: idx,
              item,
              error: errVal,
              message: String(errVal?.message || errVal),
              status: extractStatusCode(errVal)
            });
            if (onProgress) {
              try {
                onProgress({
                  completed,
                  failed,
                  total: arr.length,
                  processed: completed + failed,
                  inFlight: inFlight - 1,
                  concurrency: currentConcurrency,
                  index: idx,
                  item,
                  ok: false,
                  result: undefined,
                  error: errVal,
                  latencyMs,
                  avgLatencyMs: Math.round(totalLatencyMs / (completed + failed))
                });
              } catch {}
            }
          }
          inFlight--;
          notify();
        })();
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }

    const doneCount = completed + failed;
    return {
      results,
      errors,
      stats: {
        completed,
        failed,
        total: arr.length,
        aborted: isStopped(),
        avgLatencyMs: doneCount > 0 ? Math.round(totalLatencyMs / doneCount) : 0,
        totalMs: Math.max(0, Date.now() - batchStart),
        finalConcurrency: currentConcurrency,
        initialConcurrency,
        throttleEvents
      }
    };
  }

  // Model Gemini mà key này gọi được (generateContent).
  async function listGeminiModels(key, fetchImpl = root.fetch.bind(root)) {
    const res = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key } });
    if (!res.ok) throw new Error(`Gemini ${res.status}`);
    const data = await res.json();
    return (data.models || []).filter(m => /gemini/i.test(m.name) && m.supportedGenerationMethods?.includes('generateContent'))
      .map(m => [m.name.replace(/^models\//, ''), m.displayName || m.name]);
  }

  // Gắn một form cài đặt (Kho hoặc bảng quét) vào cùng bộ cài đặt; tự lưu khi đổi.
  // els: { provider, apiKey, model, geminiKey, geminiModel, effort, autoAnswer, customBaseUrl?, customApiKey?, customModel? }
  function bindSettingsForm(els, { load, save, onChange = () => {} }) {
    const opts = (sel, rows) => { const keep = sel.value; sel.innerHTML = rows.map(([id, label]) => `<option value="${id}">${label}</option>`).join(''); if (keep) sel.value = keep; };
    opts(els.provider, PROVIDERS); opts(els.model, MODELS); opts(els.geminiModel, GEMINI_MODELS); opts(els.effort, EFFORTS.map(e => [e, e]));
    let lastLoaded = { ...DEFAULTS };
    const read = () => ({
      provider: els.provider.value,
      apiKey: els.apiKey.value.trim(),
      model: els.model.value,
      geminiKey: els.geminiKey.value.trim(),
      geminiModel: els.geminiModel.value,
      effort: els.effort.value,
      autoAnswer: els.autoAnswer.checked,
      customBaseUrl: els.customBaseUrl ? els.customBaseUrl.value.trim() : (lastLoaded.customBaseUrl ?? DEFAULTS.customBaseUrl),
      customApiKey: els.customApiKey ? els.customApiKey.value.trim() : (lastLoaded.customApiKey ?? DEFAULTS.customApiKey),
      customModel: els.customModel ? els.customModel.value.trim() : (lastLoaded.customModel ?? DEFAULTS.customModel)
    });
    const refreshGemini = async () => {
      const key = els.geminiKey.value.trim(); if (!key) return;
      try {
        const rows = await listGeminiModels(key);
        if (!rows.length) return;
        const want = els.geminiModel.value;
        opts(els.geminiModel, rows);
        els.geminiModel.value = rows.some(([id]) => id === want) ? want : rows[0][0];
      } catch {}
    };
    const commit = async () => { const s = read(); lastLoaded = s; await save(s); onChange(s); };
    return (async () => {
      const s = { ...DEFAULTS, ...(await load()) };
      lastLoaded = s;
      for (const k of ['provider', 'apiKey', 'model', 'geminiKey', 'effort']) els[k].value = s[k];
      for (const k of ['customBaseUrl', 'customApiKey', 'customModel']) if (els[k]) els[k].value = s[k] || '';
      if (![...els.geminiModel.options].some(o => o.value === s.geminiModel)) els.geminiModel.insertAdjacentHTML('beforeend', `<option value="${s.geminiModel}">${s.geminiModel}</option>`);
      els.geminiModel.value = s.geminiModel;
      els.autoAnswer.checked = !!s.autoAnswer;
      Object.values(els).filter(Boolean).forEach(el => el.addEventListener('change', commit));
      [els.apiKey, els.geminiKey, els.customBaseUrl, els.customApiKey, els.customModel].filter(Boolean).forEach(el => el.addEventListener('input', commit));
      els.geminiKey.addEventListener('change', () => refreshGemini().then(commit));
      refreshGemini();
      onChange(s);
      return s;
    })();
  }

  root.QuizAI = {
    MODELS,
    GEMINI_MODELS,
    PROVIDERS,
    EFFORTS,
    SETTINGS_KEY,
    ANSWERS_KEY,
    DEFAULTS,
    MAX_IMAGES,
    MODEL_PRICING,
    SYLLABUS_SYNONYMS,
    isLocalBaseUrl,
    hasKey,
    isFatal,
    PACE_MS,
    _setTiming: (retry, sl) => { RETRY_MS = retry; sleep = sl; },
    providerName,
    modelOf,
    labelOf,
    schemaFor,
    geminiSchema,
    promptFor,
    answerable,
    resolveQuestionImages,
    searchSyllabus,
    builtInSyllabusContext,
    estimateBatchCost,
    runBatch,
    parseStructuredJson,
    callOpenAICompatRaw,
    ask,
    verify,
    askConsensus,
    explainDistractors,
    findSimilarQuestions,
    chatQuestion,
    listGeminiModels,
    bindSettingsForm
  };
  if (typeof module !== 'undefined') module.exports = root.QuizAI;
})(typeof globalThis !== 'undefined' ? globalThis : this);
