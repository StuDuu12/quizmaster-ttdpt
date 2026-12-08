/* Xuất/nhập câu hỏi theo mẫu JSON dễ sửa tay, cho 4 dạng: multiplechoice, match, sequences, fill.
   Thuần dữ liệu (không đụng DOM/storage) để test bằng Node. */
(function (root) {
  'use strict';
  const FORMAT = 'quizmaster-questions';
  const TYPES = ['multiplechoice', 'match', 'sequences', 'fill'];
  const str = v => typeof v === 'string' ? v.trim() : '';
  const strList = v => Array.isArray(v) ? v.map(x => typeof x === 'string' ? x.trim() : '') : null;
  const letter = i => String.fromCharCode(97 + i); // cột A: a, b, c…
  const typeOf = q => root.QuizCore ? root.QuizCore.typeOf(q) : q.type;

  function sample() {
    return {
      format: FORMAT, version: 1,
      note: 'Mỗi câu một dạng. "answer" là tùy chọn: bỏ trống nếu chưa có đáp án. Xóa các câu mẫu này trước khi nhập.',
      questions: [
        { type: 'multiplechoice', topic: 'Tên chủ đề (tùy chọn)', question: 'Chọn các ví dụ về tương tác phi tuyến.', multiple: true, options: ['Video Clip', 'Trang web', 'Movie', 'Phần mềm học liệu'], answer: ['Trang web', 'Phần mềm học liệu'] },
        { type: 'match', question: 'Ghép khái niệm (cột A) với định nghĩa (cột B).', columnA: ['Lấy mẫu', 'Lượng tử hóa', 'Tốc độ khung hình'], columnB: ['Làm tròn giá trị vật lý', 'Tần suất ghi lại tín hiệu', 'Số hình ảnh mỗi giây'], answer: { a: '2', b: '1', c: '3' } },
        { type: 'sequences', question: 'Sắp xếp các bước số hóa âm thanh.', items: ['Mã hóa', 'Thu âm analog', 'Lượng tử hóa', 'Lấy mẫu'], answer: ['Thu âm analog', 'Lấy mẫu', 'Lượng tử hóa', 'Mã hóa'] },
        { type: 'fill', question: 'Phim trong đĩa CD là một loại ______ .', blanks: 1, answer: ['CD-ROM'] }
      ]
    };
  }

  // ---- Xuất: item nội bộ + đáp án (dạng draft của ai.js) -> câu theo mẫu ----
  function toTemplateQuestion(q, value) {
    const type = typeOf(q), base = { type, question: q.question };
    const topic = q.learningBit || q.topic; if (topic) base.topic = topic;
    if (type === 'match') {
      const A = q.matchData?.colA || [], B = q.matchData?.colB || [];
      const out = { ...base, columnA: A.map(v => v.text), columnB: B.map(v => v.text) };
      if (value?.pairs?.length) out.answer = Object.fromEntries(value.pairs.map(p => [p.a, p.b]));
      return out;
    }
    if (type === 'sequences') {
      const out = { ...base, items: (q.sequenceItems?.length ? q.sequenceItems : q.steps) || [] };
      if (value?.order?.length) out.answer = value.order;
      return out;
    }
    if (type === 'fill') {
      const out = { ...base, blanks: q.blankCount || 1 };
      if (value?.blanks?.length) out.answer = value.blanks;
      return out;
    }
    const out = { ...base, multiple: q.selectionMode !== 'single', options: q.options || [] };
    if (value?.choices?.length) out.answer = value.choices;
    return out;
  }
  function toTemplate(items, answerOf = () => null) {
    return { format: FORMAT, version: 1, exportedAt: new Date().toISOString(), questions: items.map(q => toTemplateQuestion(q, answerOf(q))) };
  }

  // ---- Nhập: câu theo mẫu -> { item (kiểu kho gốc), value (đáp án dạng draft hoặc null), answered (mục có đáp án hoặc null) } ----
  function parseOne(t, i) {
    const at = msg => { throw new Error(`${t?._where || `Câu ${i + 1}`}: ${msg}`); };
    if (!t || typeof t !== 'object') at('không phải đối tượng.');
    const type = str(t.type).toLowerCase(), question = str(t.question);
    if (!TYPES.includes(type)) at(`"type" phải là một trong ${TYPES.join(', ')}.`);
    if (!question) at('thiếu "question".');
    const item = { type, question, answer: '', answerStatus: 'missing', collectionKind: 'raw', capturedAt: new Date().toISOString() };
    if (str(t.topic)) item.learningBit = str(t.topic);
    const hasAnswer = t.answer !== undefined && t.answer !== null && !(Array.isArray(t.answer) && !t.answer.length) && !(typeof t.answer === 'object' && !Array.isArray(t.answer) && !Object.keys(t.answer).length);
    let value = null, answered = null;

    if (type === 'multiplechoice') {
      const options = strList(t.options);
      if (!options || options.length < 2 || options.some(o => !o)) at('"options" cần ít nhất 2 phương án không rỗng.');
      if (new Set(options).size !== options.length) at('"options" có phương án trùng nhau.');
      item.options = options; item.selectionMode = t.multiple === false ? 'single' : 'multiple';
      if (hasAnswer) {
        const choices = strList(Array.isArray(t.answer) ? t.answer : [t.answer]);
        if (!choices || choices.some(c => !options.includes(c))) at('"answer" phải là các phương án có trong "options" (giữ nguyên chữ).');
        if (item.selectionMode === 'single' && choices.length !== 1) at('câu chọn một ("multiple": false) chỉ có một đáp án.');
        value = { choices };
        answered = { correctAnswers: choices, answer: choices.join(' | ') };
      }
    } else if (type === 'match') {
      const A = strList(t.columnA), B = strList(t.columnB);
      if (!A || !B || A.length < 2 || B.length < 2 || [...A, ...B].some(x => !x)) at('"columnA" và "columnB" cần ít nhất 2 mục không rỗng.');
      item.matchData = { colA: A.map((text, k) => ({ key: letter(k), text })), colB: B.map((text, k) => ({ key: String(k + 1), text })), pairs: [] };
      if (hasAnswer) {
        if (typeof t.answer !== 'object' || Array.isArray(t.answer)) at('"answer" của câu nối là đối tượng, ví dụ {"a":"2","b":"1"}.');
        const pairs = Object.entries(t.answer).map(([a, b]) => ({ a: String(a).toLowerCase(), b: String(b) }));
        for (const p of pairs) {
          if (!item.matchData.colA.some(x => x.key === p.a)) at(`khóa "${p.a}" không có trong cột A (a–${letter(A.length - 1)}).`);
          if (!item.matchData.colB.some(x => x.key === p.b)) at(`giá trị "${p.b}" không có trong cột B (1–${B.length}).`);
        }
        value = { pairs };
        const text = (col, key) => item.matchData[col].find(x => x.key === key).text;
        const full = pairs.map(p => ({ colA: text('colA', p.a), colB: text('colB', p.b), letter: p.a, num: p.b }));
        answered = { matchData: { ...item.matchData, pairs: full }, answer: full.map(p => `${p.colA} | ${p.colB}`).join('\n'), complete: pairs.length === A.length };
      }
    } else if (type === 'sequences') {
      const items = strList(t.items);
      if (!items || items.length < 2 || items.some(x => !x)) at('"items" cần ít nhất 2 bước không rỗng.');
      if (new Set(items).size !== items.length) at('"items" có bước trùng nhau.');
      item.sequenceItems = items;
      if (hasAnswer) {
        const order = strList(t.answer);
        if (!order || order.length !== items.length || [...order].sort().join('\u0000') !== [...items].sort().join('\u0000')) at('"answer" phải là đúng các bước trong "items", mỗi bước một lần, theo thứ tự đúng.');
        value = { order };
        answered = { correctSequence: order, answer: order.join('\n') };
      }
    } else {
      const blanks = Number.isInteger(t.blanks) ? t.blanks : 1;
      if (blanks < 1 || blanks > 20) at('"blanks" từ 1 đến 20.');
      item.blankCount = blanks;
      if (hasAnswer) {
        const list = strList(Array.isArray(t.answer) ? t.answer : [t.answer]);
        if (!list || list.length !== blanks || list.some(x => !x)) at(`"answer" cần đúng ${blanks} đáp án, mỗi ô trống một chữ.`);
        value = { blanks: list };
        answered = { answer: list.join(' | ') };
      }
    }
    if (answered) {
      const complete = answered.complete !== false; delete answered.complete;
      answered = { ...item, ...answered, collectionKind: undefined, answerStatus: complete ? 'verified' : 'partial' };
    }
    return { item, value, answered };
  }

  function fromTemplate(doc) {
    const rows = Array.isArray(doc) ? doc : doc?.questions;
    if (!Array.isArray(rows)) throw new Error(`File không đúng mẫu: cần {"format":"${FORMAT}","questions":[…]}. Dùng "Tải mẫu" để xem cấu trúc.`);
    if (!Array.isArray(doc) && doc.format && doc.format !== FORMAT) throw new Error(`File có format "${doc.format}", cần "${FORMAT}".`);
    const ok = [], errors = [];
    rows.forEach((t, i) => { try { ok.push(parseOne(t, i)); } catch (e) { errors.push(e.message); } });
    return { ok, errors, total: rows.length };
  }


  // ---------- Bảng tính (xlsx): mỗi dạng một sheet, mỗi câu một dòng ----------
  // Đáp án viết bằng SỐ cho dễ gõ: trắc nghiệm "1, 3"; nối cột "1-2, 2-1"; sắp xếp "2, 4, 1, 3".
  const fold = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
  const range = n => Array.from({ length: n }, (_, i) => i);
  const SHEET_NAME = { multiplechoice: 'Trắc nghiệm', match: 'Nối cột', sequences: 'Sắp xếp', fill: 'Điền từ' };
  const SHEET_TYPE = Object.fromEntries(Object.entries(SHEET_NAME).map(([t, n]) => [fold(n), t]));
  const splitList = v => String(v ?? '').split(/[,;\n|]+/).map(x => x.trim()).filter(Boolean);

  function toSheets(questions, { guide = false } = {}) {
    const by = t => questions.filter(q => q.type === t);
    const W = n => [18, 60, 24, ...range(n).map(() => 30)];
    const sheets = [];
    const mc = by('multiplechoice');
    if (mc.length || guide) {
      const n = Math.max(4, ...mc.map(q => q.options.length));
      sheets.push({ name: SHEET_NAME.multiplechoice, widths: [18, 60, 22, 14, ...range(n).map(() => 30)], rows: [
        ['Chủ đề', 'Câu hỏi', 'Đáp án (số phương án đúng)', 'Chọn nhiều (có/không)', ...range(n).map(i => `PA ${i + 1}`)],
        ...mc.map(q => [q.topic || '', q.question, (q.answer || []).map(a => q.options.indexOf(a) + 1).filter(Boolean).join(', '), q.multiple === false ? 'không' : 'có', ...q.options])] });
    }
    const mt = by('match');
    if (mt.length || guide) {
      const n = Math.max(4, ...mt.map(q => Math.max(q.columnA.length, q.columnB.length)));
      sheets.push({ name: SHEET_NAME.match, widths: [18, 60, 24, ...range(2 * n).map(() => 26)], rows: [
        ['Chủ đề', 'Câu hỏi', 'Đáp án (mục A-mục B)', ...range(n).map(i => `A${i + 1}`), ...range(n).map(i => `B${i + 1}`)],
        ...mt.map(q => [q.topic || '', q.question, Object.entries(q.answer || {}).map(([a, b]) => [a.charCodeAt(0) - 96, b]).sort((x, y) => x[0] - y[0]).map(([a, b]) => `${a}-${b}`).join(', '),
          ...range(n).map(i => q.columnA[i] || ''), ...range(n).map(i => q.columnB[i] || '')])] });
    }
    const sq = by('sequences');
    if (sq.length || guide) {
      const n = Math.max(4, ...sq.map(q => q.items.length));
      sheets.push({ name: SHEET_NAME.sequences, widths: W(n), rows: [
        ['Chủ đề', 'Câu hỏi', 'Đáp án (thứ tự đúng theo số bước)', ...range(n).map(i => `Bước ${i + 1}`)],
        ...sq.map(q => [q.topic || '', q.question, (q.answer || []).map(a => q.items.indexOf(a) + 1).filter(Boolean).join(', '), ...q.items])] });
    }
    const fl = by('fill');
    if (fl.length || guide) {
      const n = Math.max(2, ...fl.map(q => q.blanks || 1));
      sheets.push({ name: SHEET_NAME.fill, widths: [18, 60, 10, ...range(n).map(() => 24)], rows: [
        ['Chủ đề', 'Câu hỏi', 'Số ô', ...range(n).map(i => `Đáp án ô ${i + 1}`)],
        ...fl.map(q => [q.topic || '', q.question, q.blanks || 1, ...range(n).map(i => (q.answer || [])[i] || '')])] });
    }
    if (guide) sheets.push({ name: 'Hướng dẫn', widths: [110], rows: [['Cách điền'], ...[
      'Mỗi dạng câu hỏi một sheet, mỗi câu một dòng. Cột "Đáp án" có thể bỏ trống nếu chưa có đáp án. Xóa các dòng ví dụ trước khi nhập.',
      'Trắc nghiệm: ghi số các phương án đúng, ví dụ "2, 4" (PA 2 và PA 4). "Chọn nhiều" ghi "không" nếu chỉ được chọn một.',
      'Nối cột: ghi "mục A - mục B", ví dụ "1-2, 2-1, 3-3" nghĩa là A1 nối B2, A2 nối B1, A3 nối B3.',
      'Sắp xếp: các bước ghi theo thứ tự bất kỳ; "Đáp án" là số bước theo thứ tự đúng, ví dụ "2, 4, 1, 3".',
      'Điền từ: "Số ô" là số chỗ trống; mỗi ô một cột "Đáp án ô n".',
      'Cột "Chủ đề" tùy chọn. Có thể thêm cột phương án/bước nếu cần, miễn là đặt tên theo mẫu (PA 5, A5, B5, Bước 5…).'
    ].map(t => [t])] });
    return sheets;
  }

  // sheets: [{ name, rows }] -> { format, questions } (mỗi câu có _where để báo lỗi "Trắc nghiệm, dòng 3")
  function fromSheets(sheets) {
    const questions = [];
    let seen = 0;
    for (const sheet of sheets) {
      const type = SHEET_TYPE[fold(sheet.name)];
      if (!type) continue;
      seen++;
      const head = (sheet.rows[0] || []).map(fold);
      const col = pred => head.findIndex(pred);
      const iTopic = col(h => h === 'chu de'), iQ = col(h => h === 'cau hoi'), iAns = col(h => h.startsWith('dap an') && !/\bo\s*\d+$/.test(h));
      const group = re => head.map((h, i) => [h.match(re), i]).filter(([m]) => m).sort((a, b) => a[0][1] - b[0][1]).map(([, i]) => i);
      const opts = group(/^pa\s*(\d+)$/), colA = group(/^a\s*(\d+)$/), colB = group(/^b\s*(\d+)$/), steps = group(/^buoc\s*(\d+)$/), blanksCols = group(/^(?:dap an )?o\s*(\d+)$/);
      const iMulti = col(h => h.startsWith('chon nhieu')), iCount = col(h => h === 'so o');
      if (iQ < 0) throw new Error(`Sheet "${sheet.name}" thiếu cột "Câu hỏi" ở dòng đầu.`);
      sheet.rows.forEach((row, r) => {
        if (r === 0 || !row || row.every(c => !String(c ?? '').trim())) return;
        const cell = i => String(i >= 0 ? row[i] ?? '' : '').trim();
        const list = idx => idx.map(i => cell(i));
        const trimEnd = a => { while (a.length && !a[a.length - 1]) a.pop(); return a; };
        const q = { type, question: cell(iQ), _where: `${sheet.name}, dòng ${r + 1}` };
        if (cell(iTopic)) q.topic = cell(iTopic);
        const ans = cell(iAns);
        if (type === 'multiplechoice') {
          q.options = trimEnd(list(opts)); q.multiple = !/^(khong|no|false|0|mot|1 dap an)$/.test(fold(cell(iMulti)));
          if (ans) q.answer = splitList(ans).map(t => /^\d+$/.test(t) ? q.options[+t - 1] ?? `#${t}` : t);
        } else if (type === 'match') {
          q.columnA = trimEnd(list(colA)); q.columnB = trimEnd(list(colB));
          if (ans) {
            q.answer = {};
            for (const t of splitList(ans)) {
              const m = t.match(/^([a-z]|\d+)\s*[-–—→>=:]+\s*(\d+)$/i);
              if (!m) { q.answer = t; break; } // giữ nguyên để fromTemplate báo lỗi đúng chỗ
              q.answer[/^\d+$/.test(m[1]) ? String.fromCharCode(96 + +m[1]) : m[1].toLowerCase()] = m[2];
            }
          }
        } else if (type === 'sequences') {
          q.items = trimEnd(list(steps));
          if (ans) q.answer = splitList(ans).map(t => /^\d+$/.test(t) ? q.items[+t - 1] ?? `#${t}` : t);
        } else {
          const given = trimEnd(list(blanksCols));
          q.blanks = cell(iCount) ? Number(cell(iCount)) : Math.max(1, given.length);
          if (given.some(Boolean)) q.answer = given;
        }
        questions.push(q);
      });
    }
    if (!seen) throw new Error(`Không thấy sheet nào tên ${Object.values(SHEET_NAME).join(', ')}. Dùng "Tải file mẫu" để xem cấu trúc.`);
    return { format: FORMAT, version: 1, questions };
  }

  root.QuizTemplate = { FORMAT, TYPES, sample, toTemplate, fromTemplate, toSheets, fromSheets };
  if (typeof module !== 'undefined') module.exports = root.QuizTemplate;
})(typeof globalThis !== 'undefined' ? globalThis : this);
