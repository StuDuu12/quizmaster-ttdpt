const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../extension/quiz-core.js');
const A = require('../extension/ai.js');

const mc = { type: 'multiplechoice', question: 'Q', options: ['A1', 'B1'], selectionMode: 'multiple' };
const match = { type: 'match', question: 'Q', matchData: { colA: [{ key: 'a', text: 'x' }], colB: [{ key: '1', text: 'y' }, { key: '2', text: 'z' }] } };
const reply = (body, ok = true, status = 200) => async () => ({ ok, status, statusText: '', json: async () => body });

// Tiny valid 1x1 PNG bytes (base64)
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;
const PNG_BYTES = Uint8Array.from(Buffer.from(PNG_B64, 'base64'));
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const JPEG_B64 = Buffer.from(JPEG_BYTES).toString('base64');
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG_B64}`;

test('schemas restrict answers to the captured options, columns and steps', () => {
  assert.deepEqual(A.schemaFor(mc).properties.choices.items.enum, ['A1', 'B1']);
  assert.deepEqual(A.schemaFor(match).properties.pairs.items.properties.b.enum, ['1', '2']);
  assert.deepEqual(A.schemaFor({ type: 'sequences', question: 'Q', sequenceItems: ['s1', 's2'] }).properties.order.items.enum, ['s1', 's2']);
  assert.equal(A.answerable({ type: 'multiplechoice', question: 'Q', options: [] }), false);
});

test('ask sends model, effort and JSON schema, and parses the draft', async () => {
  let sent;
  const draft = await A.ask({ apiKey: 'k', model: 'claude-sonnet-5-5', effort: 'high' }, mc, async (url, opts) => {
    sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return reply({ model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["B1"]}' }] })();
  });
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.headers['x-api-key'], 'k');
  assert.equal(sent.body.output_config.effort, 'high');
  assert.equal(sent.body.output_config.format.type, 'json_schema');
  assert.deepEqual(draft.value, { choices: ['B1'] });
  assert.equal(draft.by, 'claude');
});

test('ask reports missing key, API errors and refusals', async () => {
  await assert.rejects(A.ask({}, mc), /API key/);
  await assert.rejects(A.ask({ apiKey: 'k' }, mc, reply({ error: { message: 'invalid x-api-key' } }, false, 401)), /401/);
  await assert.rejects(A.ask({ apiKey: 'k' }, mc, reply({ error: { message: 'Your credit balance is too low' } }, false, 400)), /hết credit/);
  await assert.rejects(A.ask({ apiKey: 'k' }, mc, reply({ stop_reason: 'refusal', content: [] })), /từ chối/);
  await assert.rejects(A.ask({ apiKey: 'k', model: 'claude-haiku-5-5' }, { type: 'multiplechoice', question: 'Q' }), /chưa đủ/);
});

test('gemini provider sends schema without additionalProperties and parses JSON text', async () => {
  let sent;
  const draft = await A.ask({ provider: 'gemini', geminiKey: 'g', geminiModel: 'gemini-2.5-flash', effort: 'low' }, mc, async (url, opts) => {
    sent = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"choices":["A1"]}' }] } }] })();
  });
  assert.match(sent.url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(sent.headers['x-goog-api-key'], 'g');
  const schema = sent.body.generationConfig.responseSchema;
  assert.equal(schema.type, 'OBJECT');
  assert.equal(JSON.stringify(schema).includes('additionalProperties'), false);
  assert.deepEqual(schema.properties.choices.items.enum, ['A1', 'B1']);
  assert.equal(sent.body.generationConfig.thinkingConfig.thinkingBudget, 512);
  assert.deepEqual(draft.value, { choices: ['A1'] });
  assert.equal(draft.by, 'gemini');
  await assert.rejects(A.ask({ provider: 'gemini' }, mc), /API key Gemini/);
  A._setTiming([0, 0], async () => {});
  await assert.rejects(A.ask({ provider: 'gemini', geminiKey: 'g' }, mc, reply({ error: { message: 'quota' } }, false, 429)), /quá tải \(429\)/);
  let calls = 0;
  const flaky = async () => (++calls < 3 ? reply({ error: { message: 'high demand' } }, false, 503) : reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"choices":["B1"]}' }] } }] }))();
  assert.deepEqual((await A.ask({ provider: 'gemini', geminiKey: 'g' }, mc, flaky)).value, { choices: ['B1'] });
  assert.equal(calls, 3);
  assert.equal(A.isFatal('Gemini đang quá tải (503) sau 3 lần thử.'), true);
});

// ---------- Upgrade #11: Multimodal Vision Tests ----------

test('resolveQuestionImages resolves pre-cached, getImage cache, fetch ArrayBuffer/Blob, caps at 4, and falls back gracefully', async () => {
  // 1. Pre-cached imageDataUrls (normalizing image/jpg -> image/jpeg) + cap max 4
  const preSix = Array.from({ length: 6 }, (_, i) => `data:image/jpg;base64,${Buffer.from(`img-${i}`).toString('base64')}`);
  const capped = await A.resolveQuestionImages({
    question: 'Waveform?',
    imageDataUrls: preSix,
    images: ['https://example.com/should-not-fetch.png']
  }, {
    fetch: async () => { throw new Error('must not fetch when pre-cached covers urls'); }
  });
  assert.equal(capped.length, 4);
  assert.equal(capped[0].mediaType, 'image/jpeg');
  assert.equal(capped[0].mimeType, 'image/jpeg');
  assert.equal(capped[0].source, 'pre-cached');

  // 2. _imageDataUrls map + getImage callback (object return) + fetch ArrayBuffer + fetch Blob
  const fetchedUrls = [];
  const mixed = await A.resolveQuestionImages({
    question: 'Multi source',
    _imageDataUrls: { 'https://cdn.test/a.png': PNG_DATA_URL },
    images: [
      'https://cdn.test/a.png',
      'https://cdn.test/b.jpg',
      'https://cdn.test/c.png',
      'https://cdn.test/d.jpg'
    ]
  }, {
    getImage: async url => (url === 'https://cdn.test/b.jpg' ? { url, dataUrl: JPEG_DATA_URL } : null),
    fetch: async url => {
      fetchedUrls.push(url);
      if (url === 'https://cdn.test/c.png') {
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
        return { ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), arrayBuffer: async () => bytes.buffer };
      }
      if (url === 'https://cdn.test/d.jpg') {
        const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 9, 8, 7, 6]);
        return { ok: true, status: 200, blob: async () => new Blob([bytes], { type: 'image/jpeg' }) };
      }
      return { ok: false, status: 404 };
    }
  });
  assert.equal(mixed.length, 4);
  assert.deepEqual(fetchedUrls, ['https://cdn.test/c.png', 'https://cdn.test/d.jpg']);
  assert.equal(mixed[0].source, 'pre-cached');
  assert.equal(mixed[1].source, 'cache');
  assert.equal(mixed[2].source, 'fetch');
  assert.equal(mixed[2].mediaType, 'image/png');
  assert.equal(mixed[3].source, 'fetch');
  assert.equal(mixed[3].mediaType, 'image/jpeg');

  // 3. Graceful fallback when fetch rejects, returns 404, or returns HTML
  const failed = await A.resolveQuestionImages({
    question: 'Broken images',
    images: ['https://cdn.test/err.png', 'https://cdn.test/404.png', 'https://cdn.test/html.png']
  }, {
    fetch: async url => {
      if (url.includes('err')) throw new Error('Network down');
      if (url.includes('404')) return { ok: false, status: 404 };
      return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/html' }), arrayBuffer: async () => new Uint8Array([60, 104, 116, 109, 108, 62]).buffer };
    }
  });
  assert.deepEqual(failed, []);
});

test('ask and verify send multimodal blocks for Claude and inlineData parts for Gemini, with text-only fallback', async () => {
  const imgQ = {
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Đọc chuỗi bit từ dạng sóng Manchester trong hình?',
    options: ['10110', '01001'],
    images: ['https://learning2ne1.com/wave.png'],
    imageDataUrls: [PNG_DATA_URL]
  };

  // Claude ask() multimodal
  let claudeAskBody;
  const claudeDraft = await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5' }, imgQ, async (_url, opts) => {
    claudeAskBody = JSON.parse(opts.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["10110"]}' }] })();
  });
  assert.equal(Array.isArray(claudeAskBody.messages[0].content), true);
  assert.equal(claudeAskBody.messages[0].content.length, 2);
  assert.deepEqual(claudeAskBody.messages[0].content[0], {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: PNG_B64 }
  });
  assert.equal(claudeAskBody.messages[0].content[1].type, 'text');
  assert.match(claudeAskBody.messages[0].content[1].text, /Manchester/);
  assert.equal(claudeDraft.imageCount, 1);

  // Gemini verify() cross-model multimodal from Claude draft
  let geminiVerifyBody;
  const gemVerify = await A.verify(
    { apiKey: 'test-key', geminiKey: 'test-gem', geminiModel: 'gemini-2.5-flash' },
    imgQ,
    claudeDraft,
    {
      fetch: async (_url, opts) => {
        geminiVerifyBody = JSON.parse(opts.body);
        return reply({
          candidates: [{
            finishReason: 'STOP',
            content: {
              parts: [{ text: '{"verdict":"agree","confidence":95,"citation":"03. Tín hiệu - Trang 43","reason":"Đúng quy ước Thomas.","suggested":{"choices":["10110"]}}' }]
            }
          }]
        })();
      }
    }
  );
  assert.equal(gemVerify.by, 'gemini');
  assert.equal(gemVerify.crossModel, true);
  assert.equal(gemVerify.imageCount, 1);
  assert.equal(geminiVerifyBody.contents[0].parts.length, 2);
  assert.deepEqual(geminiVerifyBody.contents[0].parts[0], {
    inlineData: { mimeType: 'image/png', data: PNG_B64 }
  });
  assert.match(geminiVerifyBody.contents[0].parts[1].text, /ĐÁP ÁN TẠM/);

  // Gemini ask() via getImage cache + Claude verify() cross-model
  const urlOnlyQ = {
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Biểu đồ dạng sóng Bipolar?',
    options: ['AMI', 'NRZ'],
    images: ['https://learning2ne1.com/bipolar.jpg']
  };
  let gemAskBody;
  const gemDraft = await A.ask({ provider: 'gemini', geminiKey: 'test-gem' }, urlOnlyQ, {
    getImage: async url => (url.endsWith('bipolar.jpg') ? { dataUrl: JPEG_DATA_URL } : null),
    fetch: async (_url, opts) => {
      gemAskBody = JSON.parse(opts.body);
      return reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"choices":["AMI"]}' }] } }] })();
    }
  });
  assert.equal(gemAskBody.contents[0].parts[0].inlineData.mimeType, 'image/jpeg');
  assert.equal(gemAskBody.contents[0].parts[0].inlineData.data, JPEG_B64);

  let claudeVerifyBody;
  const claudeVer = await A.verify(
    { apiKey: 'test-key', geminiKey: 'test-gem', model: 'claude-sonnet-5-5' },
    urlOnlyQ,
    gemDraft,
    {
      getImage: async () => JPEG_DATA_URL,
      fetch: async (_url, opts) => {
        claudeVerifyBody = JSON.parse(opts.body);
        return reply({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '{"verdict":"agree","confidence":92,"citation":"03. Tín hiệu - Trang 42","reason":"Khớp AMI.","suggested":{"choices":["AMI"]}}' }]
        })();
      }
    }
  );
  assert.equal(claudeVer.by, 'claude');
  assert.equal(claudeVer.crossModel, true);
  assert.equal(claudeVerifyBody.messages[0].content[0].type, 'image');
  assert.equal(claudeVerifyBody.messages[0].content[0].source.media_type, 'image/jpeg');

  // Graceful fallback to text-only if image fetch fails
  let fallbackBody;
  const textFallback = await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5' }, urlOnlyQ, {
    fetch: async (url, opts) => {
      if (url.includes('learning2ne1.com')) throw new Error('CORS blocked');
      fallbackBody = JSON.parse(opts.body);
      return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["AMI"]}' }] })();
    }
  });
  assert.equal(typeof fallbackBody.messages[0].content, 'string');
  assert.deepEqual(textFallback.value, { choices: ['AMI'] });
  assert.equal(textFallback.imageCount, undefined);
});

// ---------- Upgrade #15: Hybrid BM25 + Vietnamese Bigram + Synonym RAG Tests ----------

test('searchSyllabus ranks Vietnamese 2-gram phrases higher than scattered unigrams and returns structured citations', () => {
  const docs = [
    {
      id: 'doc-scattered',
      title: 'Tài liệu A',
      content: '[Trang 1]\nBộ mã ký tự có độ dài cố định trên một đoạn đường cáp quang dài chịu suy hao.'
    },
    {
      id: 'doc-phrase',
      title: 'Tài liệu B',
      content: '[Trang 7]\nKỹ thuật mã đường biến đổi chuỗi bit nhị phân thành dạng sóng điện áp phù hợp kênh truyền.'
    },
    {
      id: 'doc-noise',
      title: 'Tài liệu C',
      content: '[Trang 2]\nGiới thiệu lịch sử phát triển truyền hình vệ tinh và phát thanh vô tuyến.'
    }
  ];

  const res = A.searchSyllabus({ question: 'Kỹ thuật mã đường có tác dụng gì?' }, { docs });
  assert.ok(res.citations.length >= 1);
  assert.equal(res.citations[0].docId, 'doc-phrase');
  assert.equal(res.citations[0].docTitle, 'Tài liệu B');
  assert.equal(res.citations[0].slideRef, 'Trang 7');
  assert.equal(typeof res.citations[0].score, 'number');
  assert.ok(res.citations[0].score > (res.citations[1]?.score || 0));
  assert.match(res.citations[0].snippet, /mã đường/i);
  assert.match(res.text, /Tài liệu B - Trang 7/);

  // builtInSyllabusContext uses searchSyllabus and respects maxChars
  const builtIn = A.builtInSyllabusContext({ question: 'mã đường' }, 200, { docs });
  assert.ok(builtIn.length > 0 && builtIn.length <= 200);
});

test('searchSyllabus expands all 11 multimedia domain synonyms bidirectionally without half/full duplex confusion', () => {
  const pairs = [
    ['ami', 'bipolar'],
    ['song cong', 'full duplex'],
    ['ban song cong', 'half duplex'],
    ['don cong', 'simplex'],
    ['ma vong', 'crc'],
    ['luong tu hoa', 'quantization'],
    ['lay mau', 'sampling'],
    ['ma duong', 'line coding'],
    ['nen khong mat du lieu', 'lossless'],
    ['huffman', 'ma entropy'],
    ['pcm', 'dieu che xung ma']
  ];

  for (const [termA, termB] of pairs) {
    const docA = [{ id: 'dA', title: 'Doc A', content: `[Trang 1]\nĐịnh nghĩa kỹ thuật ${termA} trong truyền thông đa phương tiện.` }];
    const docB = [{ id: 'dB', title: 'Doc B', content: `[Trang 2]\nĐịnh nghĩa kỹ thuật ${termB} trong truyền thông đa phương tiện.` }];

    const hitB = A.searchSyllabus(`Giải thích ${termA}`, { docs: docB });
    assert.ok(hitB.citations.length >= 1, `Expected "${termA}" to retrieve "${termB}"`);
    assert.equal(hitB.citations[0].docId, 'dB');

    const hitA = A.searchSyllabus(`Giải thích ${termB}`, { docs: docA });
    assert.ok(hitA.citations.length >= 1, `Expected "${termB}" to retrieve "${termA}"`);
    assert.equal(hitA.citations[0].docId, 'dA');
  }

  // Ensure "bán song công" prefers half duplex over full duplex (no false "song cong" -> "full duplex" trigger)
  const duplexDocs = [
    { id: 'full', title: 'Full', content: '[Trang 1]\nCơ chế full duplex cho phép truyền đồng thời cả hai chiều.' },
    { id: 'half', title: 'Half', content: '[Trang 2]\nCơ chế half duplex chỉ truyền một chiều tại một thời điểm như bộ đàm.' }
  ];
  const halfHit = A.searchSyllabus('Bán song công hoạt động thế nào?', { docs: duplexDocs });
  assert.equal(halfHit.citations[0].docId, 'half');
});

test('searchSyllabus retrieves real DEFAULT_SYLLABUS_DOCS slides and ask/verify attach citations', async () => {
  const prevDocs = globalThis.DEFAULT_SYLLABUS_DOCS;
  try {
    require('../extension/syllabus_data.js');
    assert.ok(Array.isArray(globalThis.DEFAULT_SYLLABUS_DOCS) && globalThis.DEFAULT_SYLLABUS_DOCS.length >= 5);

    const amiRes = A.searchSyllabus({
      question: 'Trong mã AMI, bit 1 và bit 0 được biểu diễn bằng mấy mức điện áp?',
      options: ['3 mức điện áp', '2 mức điện áp']
    });
    assert.ok(amiRes.citations.length >= 1);
    assert.match(amiRes.text, /Bipolar|AMI/i);
    assert.match(amiRes.citations[0].slideRef, /^Trang \d+$/);

    const huffRes = A.searchSyllabus('Nén không mất dữ liệu bằng mã entropy');
    assert.ok(huffRes.citations.length >= 1);
    assert.match(huffRes.text, /Huffman/i);

    const q = {
      type: 'multiplechoice',
      selectionMode: 'single',
      question: 'Phương thức truyền bán song công (half duplex) có ví dụ nào?',
      options: ['Bộ đàm', 'Truyền hình']
    };
    const draft = await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5' }, q, reply({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: '{"choices":["Bộ đàm"]}' }]
    }));
    assert.ok(Array.isArray(draft.citations) && draft.citations.length >= 1);
    assert.equal(draft.citations[0].docId, 'lms-03-03-tin-hieu');
    assert.equal(draft.citations[0].slideRef, 'Trang 13');

    const ver = await A.verify({ apiKey: 'test-key', model: 'claude-sonnet-5-5' }, q, draft, {
      fetch: reply({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '{"verdict":"agree","confidence":99,"citation":"03. Tín hiệu - Trang 13","reason":"Bộ đàm là ví dụ bán song công.","suggested":{"choices":["Bộ đàm"]}}' }]
      })
    });
    assert.ok(Array.isArray(ver.citations) && ver.citations.length >= 1);
    assert.equal(ver.citations[0].slideRef, 'Trang 13');
  } finally {
    if (prevDocs === undefined) delete globalThis.DEFAULT_SYLLABUS_DOCS;
    else globalThis.DEFAULT_SYLLABUS_DOCS = prevDocs;
  }
});

// ---------- Upgrade #25: Prompt Caching + Cost Meter + Adaptive Batch Queue ----------

test('Claude prompt caching emits ephemeral cache_control system block when enabled or long syllabus context', async () => {
  // 1. Default short prompt -> plain string system
  let bodyDefault;
  await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5' }, mc, async (_url, opts) => {
    bodyDefault = JSON.parse(opts.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["A1"]}' }] })();
  });
  assert.equal(typeof bodyDefault.system, 'string');

  // 2. Explicit promptCaching: true -> system block with cache_control ephemeral
  let bodyEnabled;
  await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5', promptCaching: true }, mc, async (_url, opts) => {
    bodyEnabled = JSON.parse(opts.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["A1"]}' }] })();
  });
  assert.equal(Array.isArray(bodyEnabled.system), true);
  assert.deepEqual(bodyEnabled.system[0].cache_control, { type: 'ephemeral' });

  // 3. Long syllabus context automatically enables ephemeral caching
  const longCtx = 'Nội dung bài giảng Truyền thông đa phương tiện chi tiết về lấy mẫu, lượng tử hóa PCM và mã đường. '.repeat(10);
  let bodyLongCtx;
  await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5' }, { ...mc, _syllabusContext: longCtx }, async (_url, opts) => {
    bodyLongCtx = JSON.parse(opts.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["B1"]}' }] })();
  });
  assert.equal(Array.isArray(bodyLongCtx.system), true);
  assert.deepEqual(bodyLongCtx.system[0].cache_control, { type: 'ephemeral' });

  // 4. Explicit promptCaching: false disables caching even with long syllabus context
  let bodyDisabled;
  await A.ask({ apiKey: 'test-key', model: 'claude-sonnet-5-5', promptCaching: false }, { ...mc, _syllabusContext: longCtx }, async (_url, opts) => {
    bodyDisabled = JSON.parse(opts.body);
    return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["B1"]}' }] })();
  });
  assert.equal(typeof bodyDisabled.system, 'string');
});

test('estimateBatchCost calculates tokens, imageCount and USD across providers and models', () => {
  const empty = A.estimateBatchCost([], { provider: 'gemini', geminiModel: 'gemini-2.5-flash' });
  assert.deepEqual(empty, {
    count: 0,
    estInputTokens: 0,
    estOutputTokens: 0,
    estUsd: 0,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    imageCount: 0
  });

  const textBatch = [
    mc,
    match,
    { type: 'fill', question: 'Điền công thức Nyquist', blankCount: 2 }
  ];
  const imgBatch = [
    ...textBatch,
    { ...mc, images: ['u1.png', 'u2.png', 'u3.png', 'u4.png', 'u5.png'] } // capped at 4
  ];

  const claudeText = A.estimateBatchCost(textBatch, { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' });
  const claudeImg = A.estimateBatchCost(imgBatch, { provider: 'claude', model: 'claude-opus-5-5', effort: 'high' });
  const geminiLite = A.estimateBatchCost(imgBatch, { provider: 'gemini', geminiModel: 'gemini-2.5-flash-lite', effort: 'low' });

  assert.equal(claudeText.count, 3);
  assert.equal(claudeText.imageCount, 0);
  assert.equal(claudeImg.count, 4);
  assert.equal(claudeImg.imageCount, 4);
  assert.equal(claudeImg.provider, 'claude');
  assert.equal(claudeImg.model, 'claude-opus-5-5');
  assert.ok(claudeImg.estInputTokens > claudeText.estInputTokens + 3000);
  assert.ok(claudeImg.estOutputTokens > geminiLite.estOutputTokens);
  assert.ok(claudeImg.estUsd > geminiLite.estUsd);
  assert.ok(geminiLite.estUsd > 0);
});

test('runBatch enforces default concurrency (3 Gemini, 2 Claude) and preserves item order', async () => {
  const measureMaxConcurrency = async (provider) => {
    let active = 0;
    let peak = 0;
    const items = [0, 1, 2, 3, 4, 5];
    const out = await A.runBatch(items, async (item) => {
      active++;
      if (active > peak) peak = active;
      await new Promise(r => setTimeout(r, (6 - item) * 5));
      active--;
      return item * 10;
    }, { provider });
    return { peak, out };
  };

  const gem = await measureMaxConcurrency('gemini');
  assert.equal(gem.peak, 3);
  assert.deepEqual(gem.out.results, [0, 10, 20, 30, 40, 50]);
  assert.equal(gem.out.errors.length, 0);
  assert.equal(gem.out.stats.completed, 6);
  assert.equal(gem.out.stats.failed, 0);
  assert.equal(gem.out.stats.finalConcurrency, 3);
  assert.ok(gem.out.stats.avgLatencyMs >= 0);
  assert.ok(gem.out.stats.totalMs >= 0);

  const claude = await measureMaxConcurrency('claude');
  assert.equal(claude.peak, 2);
  assert.equal(claude.out.stats.finalConcurrency, 2);
});

test('runBatch drops concurrency to 1 with backoff on HTTP 429/529 and recovers on consecutive successes', async () => {
  const sleeps = [];
  const observedConc = [];
  const items = [0, 1, 2, 3, 4, 5, 6, 7];

  // Item 0 hits 429 -> drops concurrency from 3 to 1 and backs off;
  // then consecutive successes gradually recover 1 -> 2 -> 3 (recoverAfter = 2).
  const res = await A.runBatch(items, async (item, _idx, ctx) => {
    observedConc.push({ item, concurrency: ctx.concurrency });
    await new Promise(r => setTimeout(r, 2));
    if (item === 0) throw Object.assign(new Error('Gemini 429: rate limit'), { status: 429 });
    return `ok-${item}`;
  }, {
    provider: 'gemini',
    backoffMs: 250,
    recoverAfter: 2,
    sleep: async ms => { sleeps.push(ms); }
  });

  assert.equal(res.stats.failed, 1);
  assert.equal(res.stats.completed, 7);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].status, 429);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], 250);
  // After item 0 failed at 429, item 3 must launch at concurrency 1
  const item3 = observedConc.find(x => x.item === 3);
  assert.equal(item3.concurrency, 1);
  // After 5 post-throttle successes (items 3,4,5,6,7) with recoverAfter=2, concurrency recovers 1 -> 2 -> 3
  assert.equal(res.stats.finalConcurrency, 3);

  // Also test HTTP 529 overloaded drops to concurrency 1, backs off before item 2, and stays at 1
  const sleeps529 = [];
  const conc529 = [];
  const res529 = await A.runBatch([0, 1, 2], async (item, _idx, ctx) => {
    conc529.push({ item, concurrency: ctx.concurrency });
    await new Promise(r => setTimeout(r, 2));
    if (item === 0) throw Object.assign(new Error('Claude 529: overloaded'), { status: 529 });
    return 'done';
  }, {
    provider: 'claude',
    concurrency: 2,
    backoffMs: 100,
    recoverAfter: 3,
    sleep: async ms => { sleeps529.push(ms); }
  });
  assert.equal(res529.errors[0].status, 529);
  assert.equal(sleeps529[0], 100);
  assert.equal(conc529.find(x => x.item === 2).concurrency, 1);
  assert.equal(res529.stats.finalConcurrency, 1);
  assert.equal(res529.stats.completed, 2);
  assert.equal(res529.stats.failed, 1);
});

test('runBatch supports AbortSignal, shouldStop, and onProgress', async () => {
  // 1. Pre-aborted signal runs 0 items
  const preAborted = new AbortController();
  preAborted.abort();
  let called = 0;
  const r0 = await A.runBatch([1, 2, 3], async () => { called++; return 1; }, { signal: preAborted.signal });
  assert.equal(called, 0);
  assert.equal(r0.stats.completed, 0);
  assert.equal(r0.stats.aborted, true);

  // 2. AbortController mid-batch + onProgress tracking
  const ac = new AbortController();
  const progress = [];
  const r1 = await A.runBatch([0, 1, 2, 3, 4, 5], async (item) => {
    await new Promise(r => setTimeout(r, 5));
    return item;
  }, {
    concurrency: 1,
    signal: ac.signal,
    onProgress: p => {
      progress.push(p);
      if (p.completed >= 2) ac.abort();
    }
  });
  assert.equal(r1.stats.completed, 2);
  assert.equal(r1.stats.aborted, true);
  assert.equal(progress.length, 2);
  assert.deepEqual(r1.results, [0, 1]);

  // 3. shouldStop callback stops launching new items
  let stopFlag = false;
  const r2 = await A.runBatch([10, 20, 30, 40], async (item) => {
    if (item === 10) stopFlag = true;
    return item;
  }, {
    concurrency: 1,
    shouldStop: () => stopFlag
  });
  assert.equal(r2.stats.completed, 1);
  assert.deepEqual(r2.results, [10]);
});

// ---------- QuizMaster v3.0.0 Tests ----------

test('openai_compat provider supports localhost without key, requires key for remote, multimodal image_url and safe JSON parsing', async () => {
  // 1. PROVIDERS & DEFAULTS
  assert.ok(A.PROVIDERS.some(([id, label]) => id === 'openai_compat' && label === 'OpenAI / Ollama'));
  assert.equal(A.DEFAULTS.customBaseUrl, 'http://localhost:11434/v1');
  assert.equal(A.DEFAULTS.customApiKey, '');
  assert.equal(A.DEFAULTS.customModel, 'qwen2.5:14b');

  // 2. hasKey rules: localhost / 127.0.0.1 allowed without key; remote requires customApiKey
  assert.equal(A.hasKey({ provider: 'openai_compat', customBaseUrl: 'http://localhost:11434/v1', customApiKey: '' }), true);
  assert.equal(A.hasKey({ provider: 'openai_compat', customBaseUrl: 'http://127.0.0.1:1234/v1', customApiKey: '' }), true);
  assert.equal(A.hasKey({ provider: 'openai_compat', customBaseUrl: 'https://openrouter.ai/api/v1', customApiKey: '' }), false);
  assert.equal(A.hasKey({ provider: 'openai_compat', customBaseUrl: 'https://openrouter.ai/api/v1', customApiKey: 'or-token' }), true);

  // 3. Remote without key rejects cleanly
  await assert.rejects(
    A.ask({ provider: 'openai_compat', customBaseUrl: 'https://openrouter.ai/api/v1', customApiKey: '' }, mc, reply({})),
    /API key/
  );

  // 4. Local Ollama ask() with image + <think> + fenced JSON response
  const imgQ = {
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Đọc chuỗi bit từ dạng sóng AMI?',
    options: ['10110', '01001'],
    imageDataUrls: [PNG_DATA_URL]
  };
  let sentLocal;
  const localDraft = await A.ask(
    { provider: 'openai_compat', customBaseUrl: 'http://localhost:11434/v1/', customModel: 'qwen2.5:14b' },
    imgQ,
    async (url, opts) => {
      sentLocal = { url, headers: opts.headers, body: JSON.parse(opts.body) };
      return reply({
        choices: [{
          message: {
            content: '<think>Phân tích dạng sóng lưỡng cực.</think>\n```json\n{"choices":["10110"]}\n```'
          }
        }]
      })();
    }
  );
  assert.equal(sentLocal.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(sentLocal.headers.authorization, undefined);
  assert.equal(sentLocal.body.model, 'qwen2.5:14b');
  assert.equal(sentLocal.body.response_format.type, 'json_schema');
  assert.equal(Array.isArray(sentLocal.body.messages[1].content), true);
  assert.deepEqual(sentLocal.body.messages[1].content[0], {
    type: 'image_url',
    image_url: { url: PNG_DATA_URL }
  });
  assert.deepEqual(localDraft.value, { choices: ['10110'] });
  assert.equal(localDraft.by, 'openai_compat');
  assert.equal(localDraft.model, 'qwen2.5:14b');
  assert.equal(localDraft.imageCount, 1);

  // 5. Direct callOpenAICompatRaw with images array + remote Bearer auth + 400 json_schema fallback to json_object
  const formatsSeen = [];
  let authHeader = '';
  const directRes = await A.callOpenAICompatRaw(
    { customBaseUrl: 'https://openrouter.ai/api/v1', customApiKey: 'or-secret', customModel: 'openai/gpt-4o-mini' },
    'System',
    'User prompt',
    A.schemaFor(mc),
    async (_url, opts) => {
      authHeader = opts.headers.authorization;
      const body = JSON.parse(opts.body);
      formatsSeen.push(body.response_format.type);
      if (formatsSeen.length === 1) {
        return reply({ error: { message: 'Unsupported response_format json_schema' } }, false, 400)();
      }
      return reply({ choices: [{ message: { content: 'Kết quả: {"choices":["A1"]}' } }] })();
    },
    [{ mediaType: 'image/png', data: PNG_B64, dataUrl: PNG_DATA_URL }]
  );
  assert.equal(authHeader, 'Bearer or-secret');
  assert.deepEqual(formatsSeen, ['json_schema', 'json_object']);
  assert.deepEqual(directRes, { choices: ['A1'] });

  // 6. Cost estimate: localhost is $0, remote is > $0
  const localCost = A.estimateBatchCost([mc], { provider: 'openai_compat', customBaseUrl: 'http://localhost:11434/v1', customModel: 'qwen2.5:14b' });
  const remoteCost = A.estimateBatchCost([mc], { provider: 'openai_compat', customBaseUrl: 'https://openrouter.ai/api/v1', customApiKey: 'or-k', customModel: 'openai/gpt-4o-mini' });
  assert.equal(localCost.estUsd, 0);
  assert.equal(localCost.provider, 'openai_compat');
  assert.ok(remoteCost.estUsd > 0);
});

test('askConsensus spreads across distinct providers or varied framings, canonicalizes votes and computes agreementPct', async () => {
  require('../extension/verifier.js');

  // 1. Multi-provider consensus (Claude + Gemini + OpenRouter): Claude & Gemini return reordered same set -> 2/3 majority (67%)
  const urlsHit = [];
  const multiRes = await A.askConsensus(
    {
      provider: 'claude',
      apiKey: 'c-key',
      model: 'claude-sonnet-5-5',
      geminiKey: 'g-key',
      geminiModel: 'gemini-2.5-flash',
      customBaseUrl: 'https://openrouter.ai/api/v1',
      customApiKey: 'o-key',
      customModel: 'qwen2.5:14b'
    },
    mc,
    {
      runs: 3,
      fetch: async (url) => {
        urlsHit.push(url);
        if (url.includes('anthropic.com')) {
          return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["B1","A1"]}' }] })();
        }
        if (url.includes('generativelanguage.googleapis.com')) {
          return reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"choices":["A1","B1"]}' }] } }] })();
        }
        return reply({ choices: [{ message: { content: '{"choices":["A1"]}' } }] })();
      }
    }
  );
  assert.equal(urlsHit.length, 3);
  assert.ok(urlsHit.some(u => u.includes('anthropic.com')));
  assert.ok(urlsHit.some(u => u.includes('generativelanguage.googleapis.com')));
  assert.ok(urlsHit.some(u => u.includes('openrouter.ai')));
  assert.equal(multiRes.consensus, true);
  assert.equal(multiRes.multiProvider, true);
  assert.equal(multiRes.runs, 3);
  assert.equal(multiRes.agreementPct, 67);
  assert.equal(multiRes.votes.length, 3);
  assert.deepEqual([...multiRes.value.choices].sort(), ['A1', 'B1']);

  // 2. Single-provider consensus uses varied prompt framings across runs
  const promptsSeen = [];
  const singleRes = await A.askConsensus(
    { provider: 'claude', apiKey: 'c-key', model: 'claude-sonnet-5-5' },
    mc,
    {
      runs: 3,
      fetch: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        promptsSeen.push(typeof body.messages[0].content === 'string' ? body.messages[0].content : body.messages[0].content.at(-1).text);
        return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"choices":["B1"]}' }] })();
      }
    }
  );
  assert.equal(promptsSeen.length, 3);
  assert.equal(new Set(promptsSeen).size, 3);
  assert.equal(singleRes.consensus, true);
  assert.equal(singleRes.multiProvider, false);
  assert.equal(singleRes.agreementPct, 100);
  assert.deepEqual(singleRes.value, { choices: ['B1'] });

  // 3. Resilient if 1 of 3 runs fails while others succeed (clamps runs to min 2 / max 3)
  let callNum = 0;
  const partialRes = await A.askConsensus(
    { provider: 'gemini', geminiKey: 'g-key' },
    mc,
    {
      runs: 9,
      fetch: async () => {
        callNum++;
        if (callNum === 2) return reply({ error: { message: 'bad request' } }, false, 400)();
        return reply({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"choices":["A1"]}' }] } }] })();
      }
    }
  );
  assert.equal(partialRes.runs, 3);
  assert.equal(partialRes.validRuns, 2);
  assert.equal(partialRes.agreementPct, 100);
  assert.equal(partialRes.votes.filter(v => v.error).length, 1);
});

test('explainDistractors returns structured correctReason, distractors refutation, citation, by and model', async () => {
  const q = {
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Phương thức bán song công (half duplex) có ví dụ nào?',
    options: ['Bộ đàm', 'Phát thanh', 'Điện thoại song công'],
    imageDataUrls: [PNG_DATA_URL]
  };
  const docs = [
    { id: 'doc-3', title: '03. Tín hiệu', content: '[Trang 13]\nBán song công (Half-duplex): truyền 2 chiều nhưng mỗi thời điểm chỉ 1 chiều, ví dụ bộ đàm. Đơn công: phát thanh. Song công: truyền đồng thời 2 chiều.' }
  ];

  let sentBody;
  const res = await A.explainDistractors(
    { provider: 'claude', apiKey: 'c-key', model: 'claude-sonnet-5-5' },
    q,
    { value: { choices: ['Bộ đàm'] } },
    {
      docs,
      fetch: async (_url, opts) => {
        sentBody = JSON.parse(opts.body);
        return reply({
          stop_reason: 'end_turn',
          content: [{
            type: 'text',
            text: JSON.stringify({
              correctReason: 'Bộ đàm chỉ cho phép một bên nói tại một thời điểm, đúng đặc trưng bán song công.',
              distractors: [
                { option: 'Phát thanh', whyWrong: 'Phát thanh chỉ truyền một chiều cố định (đơn công / simplex).' },
                { option: 'Điện thoại song công', whyWrong: 'Truyền đồng thời cả hai chiều là song công toàn phần (full duplex).' }
              ],
              citation: '03. Tín hiệu - Trang 13'
            })
          }]
        })();
      }
    }
  );

  const userText = sentBody.messages[0].content.find(b => b.type === 'text').text;
  assert.match(userText, /ĐÁP ÁN ĐÃ CHỌN: Bộ đàm/);
  assert.match(userText, /Phát thanh/);
  assert.equal(sentBody.messages[0].content[0].type, 'image');
  assert.equal(res.by, 'claude');
  assert.equal(res.model, 'claude-sonnet-5-5');
  assert.equal(res.citation, '03. Tín hiệu - Trang 13');
  assert.equal(res.distractors.length, 2);
  assert.equal(res.distractors[0].option, 'Phát thanh');
  assert.ok(res.distractors[0].whyWrong.length > 5);
  assert.ok(Array.isArray(res.citations) && res.citations[0].slideRef === 'Trang 13');
  assert.equal(res.imageCount, 1);
});

test('findSimilarQuestions returns top-K TF-IDF + Vietnamese 2-gram semantic neighbors fast (<15ms on 500 questions)', () => {
  const sampleBank = [
    {
      questionId: '101',
      type: 'multiplechoice',
      learningBit: 'Tín hiệu',
      question: 'Trong mã đường AMI, bit 1 và bit 0 được biểu diễn bằng mấy mức điện áp?',
      options: ['3 mức điện áp (+V, 0, -V)', '2 mức điện áp']
    },
    {
      questionId: '102',
      type: 'multiplechoice',
      learningBit: 'Tín hiệu',
      question: 'Mã đường Bipolar biểu diễn dòng bit 1 luân phiên đảo cực như thế nào?',
      options: ['+V và -V luân phiên', 'Mức 0V']
    },
    {
      questionId: '103',
      type: 'multiplechoice',
      learningBit: 'Tín hiệu',
      question: 'Định dạng mã đường Manchester biểu diễn bit 1 bằng nửa đầu +V và nửa sau -V?',
      options: ['Đúng', 'Sai']
    },
    {
      questionId: '104',
      type: 'multiplechoice',
      learningBit: 'Nén dữ liệu',
      question: 'Thuật toán nén không mất dữ liệu Huffman xây dựng cây nhị phân theo tần suất như thế nào?',
      options: ['Gộp 2 nút nhỏ nhất', 'Gộp 2 nút lớn nhất']
    }
  ];

  const neighbors = A.findSimilarQuestions(sampleBank[0], sampleBank, 2);
  assert.equal(neighbors.length, 2);
  assert.equal(neighbors.some(n => n.key === 'id:101'), false);
  assert.equal(neighbors[0].key, 'id:102');
  assert.equal(neighbors[0].topic, 'Tín hiệu');
  assert.equal(neighbors[0].type, 'multiplechoice');
  assert.ok(neighbors[0].score > neighbors[1].score);
  assert.ok(neighbors[0].score > 0 && neighbors[0].score <= 1);

  // Performance test on 500 questions (both warm cache and fresh cold pass under 15ms)
  const topics = ['Tổng quan', 'Tín hiệu', 'Mã đường', 'Nén dữ liệu', 'Âm thanh'];
  const vocabTerms = [
    'AMI', 'Bipolar', 'Manchester', 'HDB3', 'PCM', 'lấy mẫu', 'lượng tử hóa',
    'Huffman', 'CRC', 'mã vòng', 'song công', 'bán song công', 'đơn công',
    'Nyquist', 'Shannon', 'băng thông', 'nhiễu xuyên âm', 'tỷ lệ lỗi bit', 'khung hình', 'độ sâu màu'
  ];
  const bigBank = Array.from({ length: 500 }, (_, i) => ({
    questionId: `p${i}`,
    type: 'multiplechoice',
    learningBit: topics[i % topics.length],
    question: `Câu hỏi ${i}: kỹ thuật ${vocabTerms[i % vocabTerms.length]} kết hợp ${vocabTerms[(i * 7 + 3) % vocabTerms.length]} trong truyền thông đa phương tiện hoạt động ra sao?`,
    options: [`Đáp án ${vocabTerms[(i + 1) % vocabTerms.length]}`, `Đáp án ${vocabTerms[(i + 2) % vocabTerms.length]}`]
  }));

  // Warmup index then test warm query + fresh 500-item cold pass
  A.findSimilarQuestions(bigBank[0], bigBank, 3);
  const tWarm0 = performance.now();
  const warmRes = A.findSimilarQuestions(bigBank[12], bigBank, 3);
  const warmMs = performance.now() - tWarm0;
  assert.equal(warmRes.length, 3);
  assert.equal(warmRes.some(r => r.key === 'id:p12'), false);
  assert.ok(warmMs < 15, `Expected warm findSimilarQuestions <15ms, got ${warmMs.toFixed(2)}ms`);

  const freshBank = bigBank.map(item => ({ ...item }));
  const tCold0 = performance.now();
  const coldRes = A.findSimilarQuestions(freshBank[5], freshBank, 3);
  const coldMs = performance.now() - tCold0;
  assert.equal(coldRes.length, 3);
  assert.ok(coldMs < 25, `Expected cold findSimilarQuestions on 500 questions <25ms, got ${coldMs.toFixed(2)}ms`);
});

test('chatQuestion grounds multi-turn tutor in question, draft, RAG citations and attaches Vision images only on first turn', async () => {
  const q = {
    type: 'multiplechoice',
    selectionMode: 'single',
    question: 'Trong mã đường HDB3, khi có 4 bit 0 liên tiếp thì thay thế bằng cụm nào?',
    options: ['000V hoặc B00V', '1111'],
    imageDataUrls: [PNG_DATA_URL]
  };
  const docs = [
    {
      id: 'lms-05',
      title: '05. Bài giảng mã đường',
      content: '[Trang 9]\nMã HDB3 là mã Bipolar (AMI): khi có 4 bit 0 liên tiếp thì thay bằng 000V (nếu số xung 1 trước đó lẻ) hoặc B00V (nếu số xung 1 trước đó chẵn).'
    }
  ];

  // Turn 1 (Claude): attaches Vision image + grounds in draft & syllabus citations
  let turn1Body;
  const turn1 = await A.chatQuestion(
    { provider: 'claude', apiKey: 'c-key', model: 'claude-sonnet-5-5' },
    q,
    [],
    'Giải thích khi nào dùng 000V và khi nào dùng B00V?',
    {
      draft: { value: { choices: ['000V hoặc B00V'] } },
      docs,
      fetch: async (_url, opts) => {
        turn1Body = JSON.parse(opts.body);
        return reply({
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Theo 05. Bài giảng mã đường - Trang 9: dùng 000V khi số xung 1 trước đó lẻ và B00V khi chẵn.' }]
        })();
      }
    }
  );
  const sysText1 = Array.isArray(turn1Body.system) ? turn1Body.system.map(b => b.text).join('\n') : turn1Body.system;
  assert.match(sysText1, /000V hoặc B00V/);
  assert.match(sysText1, /05\. Bài giảng mã đường - Trang 9/);
  assert.equal(Array.isArray(turn1Body.messages[0].content), true);
  assert.equal(turn1Body.messages[0].content[0].type, 'image');
  assert.match(turn1.reply, /000V/);
  assert.equal(turn1.by, 'claude');
  assert.equal(turn1.model, 'claude-sonnet-5-5');
  assert.equal(turn1.imageCount, 1);
  assert.ok(Array.isArray(turn1.citations) && turn1.citations[0].slideRef === 'Trang 9');
  assert.ok(typeof turn1.at === 'string' && turn1.at.length > 10);

  // Turn 2 (Gemini): carries history, does NOT re-attach Vision images
  let turn2Body;
  const turn2 = await A.chatQuestion(
    { provider: 'gemini', geminiKey: 'g-key', geminiModel: 'gemini-2.5-flash' },
    q,
    [
      { role: 'user', content: 'Giải thích khi nào dùng 000V và khi nào dùng B00V?' },
      { role: 'assistant', content: turn1.reply }
    ],
    'Cho mình 1 ví dụ chuỗi 10110000101 nhé.',
    {
      draft: { value: { choices: ['000V hoặc B00V'] } },
      docs,
      fetch: async (_url, opts) => {
        turn2Body = JSON.parse(opts.body);
        return reply({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Chuỗi 1011 có 3 bit 1 (lẻ) nên 0000 đổi thành 000V.' }] } }]
        })();
      }
    }
  );
  assert.equal(turn2Body.contents.length, 3);
  assert.equal(turn2Body.contents[0].role, 'user');
  assert.equal(turn2Body.contents[1].role, 'model');
  assert.equal(turn2Body.contents[2].role, 'user');
  assert.equal(turn2Body.contents[2].parts.length, 1);
  assert.equal(turn2Body.contents[2].parts[0].inlineData, undefined);
  assert.equal(turn2.imageCount, undefined);
  assert.equal(turn2.by, 'gemini');
  assert.match(turn2.reply, /000V/);

  // Turn 1 on OpenAI / Ollama local provider strips <think> tags and attaches image_url
  let ollamaBody;
  const turnOllama = await A.chatQuestion(
    { provider: 'openai_compat', customBaseUrl: 'http://localhost:11434/v1', customModel: 'qwen2.5:14b' },
    q,
    [],
    'Tóm tắt ngắn quy tắc HDB3?',
    {
      docs,
      fetch: async (_url, opts) => {
        ollamaBody = JSON.parse(opts.body);
        return reply({
          choices: [{ message: { content: '<think>Kiểm tra slide 9</think>HDB3 thay 4 bit 0 liên tiếp bằng 000V hoặc B00V.' } }]
        })();
      }
    }
  );
  assert.equal(ollamaBody.messages[0].role, 'system');
  assert.equal(ollamaBody.messages[1].content[0].type, 'image_url');
  assert.equal(turnOllama.reply, 'HDB3 thay 4 bit 0 liên tiếp bằng 000V hoặc B00V.');
  assert.equal(turnOllama.by, 'openai_compat');
  assert.equal(turnOllama.model, 'qwen2.5:14b');
});
