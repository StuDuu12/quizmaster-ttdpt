/* Shared, dependency-free parsing and question rules. DOM input is treated as data. */
(function (root) {
  'use strict';
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const normalize = value => clean(value).replace(/^(câu|lần)\s*\d+[\s:.-]*/i, '').toLowerCase();
  const fold = value => normalize(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const typeOf = q => {
    const type = String(q.type || 'multiplechoice').toLowerCase();
    return { mc: 'multiplechoice', singlechoice: 'multiplechoice', multiple_choice: 'multiplechoice', sequence: 'sequences', matching: 'match' }[type] || type;
  };
  const sourceHost = q => { try { return new URL(q.sourceUrl).hostname.toLowerCase(); } catch { return ''; } };
  const sameSite = (a, b) => sourceHost(a) === sourceHost(b);
  const keyOf = q => (sourceHost(q) ? `site:${sourceHost(q)}:` : '') + (q.questionId ? `id:${q.questionId}` : `${typeOf(q)}:${normalize(q.question)}`);
  const textOf = value => typeof value === 'object' ? value?.text || '' : String(value ?? '');
  const list = value => Array.isArray(value) ? value : [];
  // Chủ đề (Learning Bit) lấy từ URL nguồn: "host:id_learning_bit_khoa_hoc".
  function topicKeyOf(q) {
    try { const u = new URL(q.sourceUrl); const id = u.searchParams.get('id_learning_bit_khoa_hoc'); return id ? `${u.hostname}:${id}` : ''; } catch { return ''; }
  }
  // Tên chủ đề sạch: bỏ khoảng trắng thừa và chuỗi lặp ("Tổng quan Tổng quan" hoặc "Tổng quanTổng quan" -> "Tổng quan").
  function cleanTopic(value) {
    const s = clean(value);
    if (s.length >= 4 && s.length % 2 === 0) {
      const half = s.length / 2;
      if (s.slice(0, half).toLowerCase() === s.slice(half).toLowerCase()) return clean(s.slice(0, half));
    }
    const words = s.split(' ').filter(Boolean);
    if (words.length >= 2 && words.length % 2 === 0) {
      const h = words.length / 2, a = words.slice(0, h).join(' '), b = words.slice(h).join(' ');
      if (a.toLowerCase() === b.toLowerCase()) return a;
    }
    return words.join(' ');
  }
  function status(q) {
    if (q.answerStatus) return q.answerStatus;
    return ['match', 'sequences'].includes(typeOf(q)) ? 'partial' : q.answer ? 'verified' : 'missing';
  }
  function searchable(q, scope = 'all') {
    if (scope === 'question') return q.question;
    const answer = [q.answer, ...list(q.correctAnswers), ...list(q.correctSequence), ...list(q.matchData?.pairs).flatMap(p => [p.colA, p.colB])].join(' ');
    if (scope === 'answer') return answer;
    return [q.question, answer, q.questionId, q.learningBit, ...list(q.options).map(textOf), ...list(q.sequenceItems).map(textOf), ...list(q.steps).map(textOf), ...list(q.matchData?.colA).map(textOf), ...list(q.matchData?.colB).map(textOf)].join(' ');
  }
  function matches(q, query, scope = 'all') {
    const haystack = fold(searchable(q, scope));
    const terms = String(query).match(/"[^"]+"|\S+/g) || [];
    return terms.every(term => haystack.includes(fold(term.replace(/^"|"$/g, ''))));
  }
  function coverage(q) {
    return [q.questionId ? 1 : 0, status(q) === 'verified' ? 1 : 0, list(q.options).length, list(q.sequenceItems).length, list(q.correctSequence).length, list(q.matchData?.colA).length, list(q.matchData?.colB).length, q.capturedAt ? list(q.matchData?.pairs).length : 0, list(q.images).length];
  }
  function mergeInto(bank, incoming) {
    if (!incoming || typeof incoming.question !== 'string' || !clean(incoming.question)) return false;
    const item = { ...incoming, type: typeOf(incoming), question: clean(incoming.question), answer: String(incoming.answer || '') };
    let key = keyOf(item);
    if (!item.questionId && !item.capturedAt) {
      const identified = Object.values(bank).filter(q => q.questionId && sameSite(q, item) && typeOf(q) === item.type && normalize(q.question) === normalize(item.question));
      if (identified.length === 1) key = keyOf(identified[0]);
    }
    // Upgrade legacy titles within the same known (or unknown) source only.
    let oldKey = Object.keys(bank).find(k => keyOf(bank[k]) === key);
    if (!oldKey && item.questionId) oldKey = Object.keys(bank).find(k => !bank[k].questionId && sameSite(bank[k], item) && typeOf(bank[k]) === item.type && normalize(bank[k].question) === normalize(item.question));
    const previous = oldKey ? bank[oldKey] : null;
    const now = new Date().toISOString();
    const merged = { ...previous, ...item, createdAt: previous?.createdAt || item.createdAt || now };
    for (const field of ['options', 'sequenceItems', 'images', 'imageUrl', 'matchData', 'sourceUrl', 'questionId', 'learningBit']) {
      if (item[field] == null || (Array.isArray(item[field]) && !item[field].length)) merged[field] = previous?.[field] ?? item[field];
    }
    // Accumulate confirmed pairs by their text, not shuffled display labels.
    if (item.type === 'match' && previous?.matchData && item.matchData) {
      const colA = list(item.matchData.colA).length ? item.matchData.colA : previous.matchData.colA;
      const colB = list(item.matchData.colB).length ? item.matchData.colB : previous.matchData.colB;
      const pairs = new Map();
      const confirmedPrevious = previous.capturedAt || previous.answerStatus === 'verified' ? list(previous.matchData.pairs) : [];
      const confirmedIncoming = item.capturedAt || item.answerStatus === 'verified' ? list(item.matchData.pairs) : [];
      [...confirmedPrevious, ...confirmedIncoming].forEach(p => {
        const a = list(colA).find(a => normalize(textOf(a)) === normalize(p.colA));
        const b = list(colB).find(b => normalize(textOf(b)) === normalize(p.colB));
        if (a && b) pairs.set(normalize(p.colA), { ...p, letter: a.key, num: b.key });
      });
      merged.matchData = { colA, colB, pairs: [...pairs.values()] };
      if (!item.capturedAt && previous.capturedAt) {
        merged.answer = previous.answer;
        merged.answerStatus = previous.answerStatus;
      }
      if (pairs.size && pairs.size === list(colA).length) {
        merged.answerStatus = 'verified';
        merged.answer = [...pairs.values()].map(p => `${p.colA} | ${p.colB}`).join('\n');
      }
    }
    if (previous && status(previous) === 'verified' && status(item) !== 'verified') {
      for (const field of ['answer', 'answerStatus', 'correctAnswers', 'correctSequence']) if (previous[field] !== undefined) merged[field] = previous[field];
      if (!merged.answerStatus) merged.answerStatus = 'verified';
    }
    if (!item.answer && previous?.answer) merged.answer = previous.answer;
    if (previous?.capturedAt && !(status(item) === 'verified' && status(previous) !== 'verified') && (!item.capturedAt || Date.parse(previous.capturedAt) > Date.parse(item.capturedAt))) {
      for (const field of ['answer', 'answerStatus', 'correctAnswers', 'correctSequence', 'matchData', 'options', 'sequenceItems', 'images', 'imageUrl', 'capturedAt']) {
        const prevVal = previous[field];
        const nextVal = item[field];
        const prevEmptyArr = Array.isArray(prevVal) && !prevVal.length;
        const nextHasArr = Array.isArray(nextVal) && nextVal.length > 0;
        if (prevVal !== undefined && prevVal !== null && !(prevEmptyArr && nextHasArr)) merged[field] = prevVal;
      }
      if (Array.isArray(merged.images) && merged.images.length && !merged.imageUrl) {
        merged.imageUrl = merged.images[0];
      }
    }
    if (previous && status(item) === 'missing' && status(previous) === 'partial') {
      merged.answerStatus = 'partial';
      if (previous.matchData) merged.matchData = previous.matchData;
    }
    if (previous && previous.answer && item.answer && previous.answer !== item.answer && status(previous) === 'verified' && status(item) === 'verified' && !['match', 'sequences'].includes(item.type)) {
      merged.answerVariants = [...new Set([...list(previous.answerVariants), previous.answer, item.answer])];
    }
    if (previous) merged.updatedAt = now;
    if (oldKey && oldKey !== key) delete bank[oldKey];
    bank[key] = merged;
    return !previous;
  }
  function bankFrom(...sources) {
    const bank = {};
    for (const source of sources) for (const q of Array.isArray(source) ? source : Object.values(source || {})) mergeInto(bank, q);
    return bank;
  }
  function expected(q) {
    if (status(q) !== 'verified') return null;
    if (typeOf(q) === 'sequences') return list(q.correctSequence).length ? q.correctSequence : null;
    if (typeOf(q) === 'match') return list(q.matchData?.pairs).length ? Object.fromEntries(q.matchData.pairs.map(p => [p.letter, p.num])) : null;
    if (typeOf(q) === 'multiplechoice') return list(q.correctAnswers).length ? q.correctAnswers : String(q.answer || '').split(/\s*\|\s*/).filter(Boolean);
    return q.answer;
  }
  // Đáp án máy chủ đã xác nhận -> dạng đáp án Kho ({choices}|{pairs}|{order}|{blanks}); null nếu chưa đủ.
  function answerValueOf(q) {
    const exp = expected(q);
    if (exp === null || exp === undefined) return null;
    const type = typeOf(q);
    if (type === 'match') { const pairs = rekeyMatchPairs(q, { pairs: Object.entries(exp).filter(([a, b]) => a && b).map(([a, b]) => ({ a, b })) }); return pairs.length ? { pairs } : null; }
    if (type === 'sequences') return { order: exp };
    if (type === 'fill') return { blanks: String(exp).split(/\s*\|\s*/) };
    return list(exp).length ? { choices: exp } : null;
  }
  function grade(q, answer) {
    const correct = expected(q);
    if (correct === null) return null;
    if (typeOf(q) === 'sequences') return Array.isArray(answer) && answer.length === correct.length && correct.every((s, i) => normalize(s) === normalize(answer[i]));
    if (typeOf(q) === 'match') return !!answer && Object.entries(correct).every(([a, b]) => String(answer[a]) === String(b));
    if (typeOf(q) === 'multiplechoice') {
      const given = (Array.isArray(answer) ? answer : answer ? [answer] : []).map(normalize).sort();
      return JSON.stringify(given) === JSON.stringify(correct.map(normalize).sort());
    }
    return normalize(answer) === normalize(correct);
  }
  function own(panel, selector) {
    // The source contains malformed/nested .form-ques divs.
    return [...panel.querySelectorAll(selector)].filter(el => el.closest('.form-ques') === panel);
  }
  function extractQuiz(doc, sourceUrl) {
    return [...doc.querySelectorAll('.form-ques')].map((panel, index) => {
      const title = own(panel, '.title, h5, #question')[0];
      if (!title) return null;
      const titleClone = title.cloneNode(true);
      titleClone.querySelectorAll('.exam').forEach(el => el.remove());
      const question = clean(titleClone.textContent);
      const selects = own(panel, 'select');
      const sort = own(panel, 'ul.sortable, ol.sortable, [id^="sortable"]')[0];
      const type = sort ? 'sequences' : selects.length ? 'match' : own(panel, 'input[type="text"], textarea').length ? 'fill' : 'multiplechoice';
      const idInput = own(panel, 'input[name]').find(el => /^id\d+$/.test(el.name));
      const images = own(panel, 'img[src]').map(img => { try { return new URL(img.getAttribute('src'), sourceUrl).href; } catch { return ''; } }).filter(Boolean);
      const q = { type, question, questionId: idInput?.value, questionIndex: index, answer: '', answerStatus: 'missing', sourceUrl, images, imageUrl: images[0] || null };
      if (type === 'multiplechoice') {
        q.selectionMode = own(panel, 'input[type="checkbox"]').length ? 'multiple' : 'single';
        q.options = own(panel, 'label').filter(el => el.querySelector('input[type="checkbox"],input[type="radio"]')).map(el => clean(el.textContent));
        q.optionValues = own(panel, 'input[type="checkbox"],input[type="radio"]').map(el => ({ value: el.value, text: clean(el.closest('label')?.textContent), name: el.name }));
      }
      if (type === 'fill') q.blankCount = own(panel, 'input[type="text"], textarea').length;
      if (sort) q.sequenceItems = [...sort.querySelectorAll('li')].map(el => clean(el.textContent)).filter(Boolean);
      if (type === 'match') {
        const colA = [], colB = [];
        own(panel, 'table tr').forEach(row => {
          const cells = [...row.children].filter(el => el.tagName === 'TD');
          const a = clean(cells[0]?.textContent).match(/^([a-z])\.\s*(.*)$/i);
          const b = clean(cells[1]?.textContent).match(/^(\d+)\.\s*(.*)$/);
          if (a) colA.push({ key: a[1].toLowerCase(), text: a[2] });
          if (b) colB.push({ key: b[1], text: b[2] });
        });
        q.matchData = { colA, colB, pairs: [] };
      }
      return q;
    }).filter(Boolean);
  }
  function cellLines(cell) {
    const clone = cell.cloneNode(true);
    clone.querySelectorAll('script,style').forEach(el => el.remove());
    clone.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
    clone.querySelectorAll('li').forEach(el => el.append('\n'));
    return clone.textContent.split('\n').map(clean).filter(Boolean);
  }
  function extractResults(doc, rich = [], sourceUrl = '', trustedAttempt = false) {
    const items = [];
    for (const table of doc.querySelectorAll('table')) {
      const header = [...(table.querySelector('thead tr') || table.querySelector('tr'))?.children || []].map(el => fold(el.textContent));
      const qCol = header.findIndex(t => t === 'cau hoi');
      const aCol = header.findIndex(t => t.includes('dap an dung'));
      if (qCol < 0 || aCol < 0) continue;
      let rowIndex = 0;
      for (const row of table.querySelectorAll('tr')) {
        const cells = [...row.children].filter(el => el.tagName === 'TD');
        if (!cells[qCol] || !cells[aCol]) continue;
        const qCell = cells[qCol].cloneNode(true);
        const badge = qCell.querySelector('small,.badge,.text-muted');
        const sourceType = clean(badge?.textContent).toLowerCase() || 'multiplechoice';
        const type = typeOf({ type: sourceType });
        qCell.querySelectorAll('small,.badge,.text-muted').forEach(el => el.remove());
        const question = clean(qCell.textContent);
        const candidate = rich[rowIndex];
        // Only a direct quiz->POST->result request chain can vouch for an attempt.
        // A cached page from another tab is not evidence, even if the title matches.
        const r = trustedAttempt && candidate && normalize(candidate.question) === normalize(question) ? candidate : undefined;
        rowIndex++;
        if (!question) continue;
        const lines = cellLines(cells[aCol]);
        const answer = lines.join('\n');
        const q = { ...r, type, sourceType, question, answer, sourceUrl, learningBit: cleanTopic(cellLines(cells[6])[0] || cells[6]?.textContent), capturedAt: new Date().toISOString(), answerStatus: answer && fold(answer) !== 'bo trong' ? 'verified' : 'missing' };
        if (type === 'sequences') {
          // A lone step (the current server response) is not an ordered answer.
          const steps = lines.length > 1 ? lines : answer.split(/\s*(?:→|->)\s*/).filter(Boolean);
          if (steps.length > 1 && (!r?.sequenceItems?.length || steps.length === r.sequenceItems.length)) q.correctSequence = steps;
          else q.answerStatus = answer ? 'partial' : 'missing';
        } else if (type === 'match') {
          const pairs = lines.map(line => line.split(/\s*\|\s*/)).filter(p => p.length === 2).map(([colA, colB]) => {
            const a = r?.matchData?.colA?.find(a => normalize(a.text) === normalize(colA));
            const b = r?.matchData?.colB?.find(b => normalize(b.text) === normalize(colB));
            return { colA, colB, letter: a?.key || '', num: b?.key || '' };
          });
          q.matchData = { colA: r?.matchData?.colA || [], colB: r?.matchData?.colB || [], pairs };
          q.answerStatus = q.matchData.colA.length && pairs.length === q.matchData.colA.length && pairs.every(p => p.letter && p.num) ? 'verified' : answer ? 'partial' : 'missing';
        } else if (type === 'multiplechoice') {
          const all = list(r?.options);
          const parts = lines.flatMap(s => s.split(/\s*\|\s*/)).filter(Boolean);
          q.correctAnswers = parts.length && (!all.length || parts.every(s => all.some(o => normalize(o) === normalize(s)))) ? parts : [answer];
        }
        items.push(q);
      }
    }
    return items;
  }
  function toRaw(item) {
    const raw = {};
    for (const key of ['question', 'questionId', 'type', 'sourceType', 'sourceUrl', 'questionIndex', 'learningBit', 'images', 'imageUrl', 'options', 'optionValues', 'sequenceItems', 'steps', 'selectionMode', 'blankCount', 'createdAt', 'capturedAt']) {
      if (item[key] !== undefined) raw[key] = JSON.parse(JSON.stringify(item[key]));
    }
    if (item.matchData) raw.matchData = {
      colA: (item.matchData.colA || []).map(v => ({ key: v.key, text: v.text })),
      colB: (item.matchData.colB || []).map(v => ({ key: v.key, text: v.text })), pairs: []
    };
    if (item.optionValues) raw.optionValues = item.optionValues.map(v => ({ value: v.value, text: v.text, name: v.name }));
    raw.answer = ''; raw.answerStatus = 'missing'; raw.collectionKind = 'raw';
    return raw;
  }
  function rawBankFrom(...sources) {
    const bank = {};
    for (const source of sources) {
      for (const row of Array.isArray(source) ? source : Object.values(source || {})) {
        if (!row || typeof row.question !== 'string' || !row.question.trim()) continue;
        mergeInto(bank, toRaw(row));
      }
    }
    return bank;
  }
  function siteOf(q) {
    const host = sourceHost(q);
    return host === 'test.learning2ne1.com' ? 'test' : host === 'learning2ne1.com' ? 'real' : 'unknown';
  }
  function answerState(q) {
    const hasText = value => clean(value) && fold(value) !== 'bo trong';
    const hasAnswer = hasText(q.answer) || list(q.correctAnswers).some(hasText) || list(q.correctSequence).some(hasText) || list(q.matchData?.pairs).some(p => hasText(p.colA || p.textA) && hasText(p.colB || p.textB));
    return !hasAnswer ? 'missing' : status(q) === 'verified' ? 'verified' : 'partial';
  }
  function hasStructure(q) {
    const t = typeOf(q);
    if (t === 'match') return !!(list(q.matchData?.colA).length && list(q.matchData?.colB).length);
    if (t === 'sequences') return (list(q.sequenceItems).length || list(q.steps).length) > 1;
    if (t === 'fill') return true;
    return list(q.options).length > 0;
  }
  function answerMatchesStructure(legacy, target) {
    const t = typeOf(target);
    if (t === 'multiplechoice') {
      const opts = list(target.options).map(normalize);
      const ans = list(legacy.correctAnswers).length ? list(legacy.correctAnswers) : String(legacy.answer || '').split(/\s*\|\s*/).filter(Boolean);
      return ans.length > 0 && ans.every(a => opts.includes(normalize(a)));
    }
    if (t === 'match') {
      const colA = list(target.matchData?.colA).map(x => normalize(textOf(x)));
      const colB = list(target.matchData?.colB).map(x => normalize(textOf(x)));
      const pairs = list(legacy.matchData?.pairs).length
        ? list(legacy.matchData.pairs).map(p => [normalize(p.colA || p.textA), normalize(p.colB || p.textB)])
        : String(legacy.answer || '').split(/\r?\n/).map(l => l.split(/\s*\|\s*/).map(normalize)).filter(p => p.length >= 2);
      return pairs.length > 0 && pairs.some(([a, b]) => colA.includes(a) && colB.includes(b));
    }
    if (t === 'sequences') {
      const items = (list(target.sequenceItems).length ? list(target.sequenceItems) : list(target.steps)).map(normalize);
      const steps = list(legacy.correctSequence).length ? list(legacy.correctSequence) : String(legacy.answer || '').split(/\r?\n\s*(?:->|→)\s*|\s*(?:->|→)\s*/).map(clean).filter(Boolean);
      return steps.length > 0 && steps.some(s => items.includes(normalize(s)));
    }
    return false;
  }
  function copyMissingStructure(dst, src) {
    const t = typeOf(dst);
    if (t === 'multiplechoice' && !list(dst.options).length && list(src.options).length) {
      dst.options = [...src.options];
      if (!dst.selectionMode && src.selectionMode) dst.selectionMode = src.selectionMode;
    } else if (t === 'sequences' && !list(dst.sequenceItems).length && !list(dst.steps).length) {
      if (list(src.sequenceItems).length) dst.sequenceItems = [...src.sequenceItems];
      else if (list(src.steps).length) dst.steps = [...src.steps];
    } else if (t === 'match' && (!list(dst.matchData?.colA).length || !list(dst.matchData?.colB).length) && list(src.matchData?.colA).length && list(src.matchData?.colB).length) {
      const pairs = list(dst.matchData?.pairs).map(p => {
        const a = src.matchData.colA.find(x => normalize(x.text) === normalize(p.colA || p.textA));
        const b = src.matchData.colB.find(x => normalize(x.text) === normalize(p.colB || p.textB));
        return { ...p, letter: a?.key || p.letter || '', num: b?.key || p.num || '' };
      });
      dst.matchData = { colA: src.matchData.colA.map(x => ({ ...x })), colB: src.matchData.colB.map(x => ({ ...x })), pairs };
    }
  }
  // Bản cũ lấy từ trang kết quả (không có questionId hoặc thiếu lựa chọn/cột) được gộp hoặc mượn cấu trúc từ bản đầy đủ cùng dạng và nội dung.
  function absorbLegacy(records) {
    const textKey = q => typeOf(q) + '|' + normalize(q.question);
    const withId = new Map();
    const structuredByText = new Map();
    for (const q of records) {
      // Tự khôi phục các bước từ chuỗi đáp án có dấu -> / → cho câu sắp xếp bản cũ thiếu sequenceItems
      if (typeOf(q) === 'sequences' && !list(q.sequenceItems).length && !list(q.steps).length && q.answer) {
        const parsed = String(q.answer).split(/\r?\n\s*(?:->|→)\s*|\s*(?:->|→)\s*/).map(clean).filter(Boolean);
        if (parsed.length >= 2) q.steps = parsed;
      }
      const tk = textKey(q);
      if (q.questionId) (withId.get(tk) || withId.set(tk, []).get(tk)).push(q);
      if (hasStructure(q)) (structuredByText.get(tk) || structuredByText.set(tk, []).get(tk)).push(q);
    }
    const pickUniqueTarget = (legacy, candidates) => {
      if (!candidates?.length) return null;
      if (candidates.length === 1) return candidates[0];
      // 1) Cùng một questionId xuất hiện trên cả trang test & trang thật -> cùng 1 câu hỏi
      const distinctIds = new Set(candidates.map(c => String(c.questionId || '')).filter(Boolean));
      if (distinctIds.size === 1) {
        return candidates.find(c => sameSite(c, legacy) && hasStructure(c))
          || candidates.find(c => sourceHost(c) === 'learning2ne1.com' && hasStructure(c))
          || candidates.find(hasStructure)
          || candidates[0];
      }
      // 2) Phân định duy nhất dựa trên nội dung đáp án của bản cũ khớp cấu trúc của đúng 1 ID
      const byAnswer = candidates.filter(c => hasStructure(c) && answerMatchesStructure(legacy, c));
      const ansIds = new Set(byAnswer.map(c => String(c.questionId || '')).filter(Boolean));
      if (byAnswer.length && ansIds.size === 1) {
        return byAnswer.find(c => sameSite(c, legacy)) || byAnswer.find(c => sourceHost(c) === 'learning2ne1.com') || byAnswer[0];
      }
      return null;
    };
    const drop = new Set();
    for (const legacy of records) {
      const tk = textKey(legacy);
      // Bản không có nguồn (sourceUrl) nhưng cùng questionId và cùng nội dung với bản đã có nguồn -> cùng một câu (vd nhập JSON hoặc máy cũ đẩy khóa "id:N"): gộp, không đếm đôi.
      if (legacy.questionId && !sourceHost(legacy)) {
        const twins = (withId.get(tk) || []).filter(c => c !== legacy && sourceHost(c) && String(c.questionId) === String(legacy.questionId));
        // Chỉ gộp vào bản của trang thật (nguồn chính); nguồn chưa rõ so với trang test vẫn giữ riêng để không trộn lẫn hai trang.
        const twin = twins.find(c => sourceHost(c) === 'learning2ne1.com') || null;
        if (twin) {
          copyMissingStructure(twin, legacy);
          (twin.mergedKeys = twin.mergedKeys || []).push(keyOf(legacy));
          drop.add(legacy);
          continue;
        }
      }
      if (!legacy.questionId) {
        const candidates = withId.get(tk);
        const target = pickUniqueTarget(legacy, candidates);
        if (!target) {
          if (!hasStructure(legacy) && candidates?.length) {
            // Nếu mọi questionId trùng nội dung đều đã có đầy đủ cấu trúc (options/colA-colB/steps)
            // và bản cũ thiếu ID không chứa đáp án độc nhất bị thất lạc -> gộp/loại bỏ bản cũ trùng lặp.
            const byId = new Map();
            for (const c of candidates) {
              const cid = String(c.questionId || '');
              if (!cid) continue;
              (byId.get(cid) || byId.set(cid, []).get(cid)).push(c);
            }
            const idGroups = [...byId.values()];
            const allIdsStructured = idGroups.length > 0 && idGroups.every(grp => grp.some(hasStructure));
            const noUniqueAnswerLost = answerState(legacy) === 'missing'
              || idGroups.every(grp => grp.some(c => answerState(c) !== 'missing'));
            if (allIdsStructured && noUniqueAnswerLost) {
              const legKey = keyOf(legacy);
              for (const grp of idGroups) {
                for (const c of grp) {
                  if (hasStructure(c)) {
                    c.mergedKeys = c.mergedKeys || [];
                    if (!c.mergedKeys.includes(legKey)) c.mergedKeys.push(legKey);
                  }
                }
              }
              drop.add(legacy);
              continue;
            }
          }
          // Không có bản ID duy nhất để gộp hẳn, nhưng nếu có bản đầy đủ khớp cấu trúc duy nhất thì mượn cột/lựa chọn
          if (!hasStructure(legacy)) {
            const donor = pickUniqueTarget(legacy, (structuredByText.get(tk) || []).filter(c => c !== legacy));
            if (donor) copyMissingStructure(legacy, donor);
          }
          continue;
        }
        if (answerState(target) === 'missing' && answerState(legacy) !== 'missing') {
          for (const f of ['answer', 'answerStatus', 'correctAnswers', 'correctSequence', 'sourceType']) if (legacy[f] !== undefined) target[f] = legacy[f];
          if (list(legacy.matchData?.pairs).length) target.matchData = { ...(target.matchData || {}), pairs: legacy.matchData.pairs };
          target.collectionKind = 'answered';
        }
        copyMissingStructure(target, legacy);
        (target.mergedKeys = target.mergedKeys || []).push(keyOf(legacy));
        drop.add(legacy);
      } else if (!hasStructure(legacy)) {
        // Bản có ID (vd bản cũ trên trang test từ show_score) bị thiếu cột/lựa chọn -> mượn từ bản đầy đủ cùng câu
        const donor = pickUniqueTarget(legacy, (structuredByText.get(tk) || []).filter(c => c !== legacy));
        if (donor) copyMissingStructure(legacy, donor);
      }
    }
    return records.filter(q => !drop.has(q));
  }
  function splitBanks(answered, raw) {
    // Match only the exact source key; a shared source ID cannot cross websites.
    const records = new Map();
    for (const q of Array.isArray(raw) ? raw : Object.values(raw || {})) records.set(keyOf(q), toRaw(q));
    for (const q of Array.isArray(answered) ? answered : Object.values(answered || {})) {
      const old = records.get(keyOf(q));
      const state = answerState(q);
      const merged = { ...old, ...q, answerStatus: state, collectionKind: state === 'missing' ? 'raw' : 'answered' };
      for (const field of ['options', 'sequenceItems', 'steps', 'images', 'imageUrl', 'matchData']) {
        if (q[field] == null || (Array.isArray(q[field]) && !q[field].length)) merged[field] = old?.[field] ?? q[field];
      }
      if (q.matchData && old?.matchData) merged.matchData = {
        ...q.matchData,
        colA: list(q.matchData.colA).length ? q.matchData.colA : old.matchData.colA,
        colB: list(q.matchData.colB).length ? q.matchData.colB : old.matchData.colB
      };
      records.set(keyOf(q), merged);
    }
    const all = absorbLegacy([...records.values()]);
    return { all, answered: all.filter(q => answerState(q) !== 'missing'), unanswered: all.filter(q => answerState(q) === 'missing').map(toRaw) };
  }
  // Trang LMS xáo cột B mỗi lượt và chấm theo NỘI DUNG chữ, nên số cột B lưu trong Kho chỉ đúng với lần chụp đó.
  // Đổi đáp án về số của câu q đang xem theo chữ. ref: bản câu mà các số tham chiếu, dùng khi đáp án không kèm chữ.
  // Có chữ mà câu q không có mục đó thì để b rỗng, không đoán theo số.
  function rekeyMatchPairs(q, value, ref = null) {
    const cols = x => [list(x?.matchData?.colA), list(x?.matchData?.colB)];
    const [A, B] = cols(q), [RA, RB] = cols(ref?.matchData ? ref : q);
    const byKey = (col, k) => col.find(x => String(x.key).toLowerCase() === String(k ?? '').toLowerCase());
    const byText = (col, t) => col.find(x => normalize(textOf(x)) === normalize(t));
    return list(value?.pairs).map(p => {
      const colA = p.colA || textOf(byKey(RA, p.a) || ''), colB = p.colB || textOf(byKey(RB, p.b) || '');
      const a = colA ? byText(A, colA)?.key : p.a, b = colB ? byText(B, colB)?.key : p.b;
      return { ...p, a: a ?? '', b: b ?? '', colA, colB };
    });
  }
  const api = { clean, normalize, rekeyMatchPairs, fold, typeOf, sourceHost, keyOf, topicKeyOf, cleanTopic, answerValueOf, status, hasStructure, searchable, matches, coverage, mergeInto, bankFrom, expected, grade, extractQuiz, extractResults, toRaw, rawBankFrom, siteOf, answerState, splitBanks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QuizCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
