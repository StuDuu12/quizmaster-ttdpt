/* Tạo file Word (.docx) từ danh sách câu hỏi, không phụ thuộc thư viện. Chỉ dựng tài liệu; app.js lo phần lấy đáp án và tải ảnh. */
(function (root) {
  'use strict';
  const Xlsx = root.QuizXlsx || (typeof require === 'function' ? require('./xlsx.js') : null);
  const enc = new TextEncoder();
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG = 'http://schemas.openxmlformats.org/package/2006';
  const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;
  const PAGE_W = 9638;                         // bề rộng phần chữ, khổ A4 lề 2 cm (đơn vị 1/20 pt)
  const IMG_MAX_W = 14 * 360000, IMG_MAX_H = 8 * 360000; // 14 x 8 cm (đơn vị EMU)

  // Dấu, màu chữ, màu nền của từng trạng thái đáp án
  const STATUS = {
    right: { mark: '☑', color: '15803D', fill: 'E8F6EC' },
    wrong: { mark: '☒', color: 'B91C1C', fill: 'FDECEC' },
    check: { mark: '☑', color: 'B45309', fill: 'FEF3E2' },
    draft: { mark: '☑', color: '1D4ED8', fill: 'EAF1FE' },
    none: { mark: '☐', color: '64748B', fill: 'F1F5F9' }
  };
  const letter = i => String.fromCharCode(65 + i);
  const xml = s => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------- chữ và đoạn ----------
  // o: { b, i, u, color, size (nửa pt), sym }
  function run(text, o = {}) {
    const pr = (o.sym ? '<w:rFonts w:ascii="Segoe UI Symbol" w:eastAsia="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol" w:cs="Segoe UI Symbol"/>' : '')
      + (o.b ? '<w:b/>' : '') + (o.i ? '<w:i/>' : '') + (o.color ? `<w:color w:val="${o.color}"/>` : '')
      + (o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : '') + (o.u ? '<w:u w:val="single"/>' : '');
    const body = String(text ?? '').split(/\r?\n/).map(t => `<w:t xml:space="preserve">${xml(t)}</w:t>`).join('<w:br/>');
    return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}${body}</w:r>`;
  }
  const TAB = '<w:r><w:tab/></w:r>';
  const mark = (st, size) => run(st.mark, { sym: 1, color: st.color, size });
  const para = (style, content, o = {}) => `<w:p><w:pPr><w:pStyle w:val="${style}"/>${o.keep ? '<w:keepNext/>' : ''}${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : ''}${o.center ? '<w:jc w:val="center"/>' : ''}</w:pPr>${content}</w:p>`;

  // ---------- bảng ----------
  // rows: [{ head, cells: [{ x: nội dung các run, fill, center }] }]; keep: giữ dính với đoạn sau
  function table(widths, rows, keep) {
    const line = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(k => `<w:${k} w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>`).join('');
    const total = widths.reduce((a, b) => a + b, 0);
    return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:tblBorders>${line}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.map((r, ri) => {
      const stick = keep || ri < rows.length - 1;
      return `<w:tr><w:trPr><w:cantSplit/>${r.head ? '<w:tblHeader/>' : ''}</w:trPr>${r.cells.map((c, i) => `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${c.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${c.fill}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr>${para('QMCell', c.x, { keep: stick, center: c.center })}</w:tc>`).join('')}</w:tr>`;
    }).join('')}</w:tbl>`;
  }

  // ---------- một câu ----------
  function questionXml(q, num, ctx) {
    const st = STATUS[q.status] || STATUS.none;
    const blocks = []; // mỗi khối nhận keep=true để không bị tách trang giữa câu
    blocks.push(keep => para('QMMeta', run(`Câu ${num}`, { b: 1, color: '1E3A8A', size: 24 }) + run(`   ${[q.typeLabel, q.id ? '#' + q.id : ''].filter(Boolean).join(' · ')}`, { color: '64748B', size: 18 })
      + TAB + mark(st, 20) + run(' ' + q.statusLabel, { b: 1, color: st.color, size: 19 }), { keep }));
    blocks.push(keep => para('QMStem', stemRuns(q, st), { keep }));
    for (const img of q.images || []) {
      blocks.push(img.data
        ? keep => para('QMImage', imageXml(img, `Hình minh họa câu ${num}`, ctx), { keep })
        : keep => para('QMNote', run(`[Không tải được ảnh: ${img.url}]`, { i: 1, color: 'B91C1C' }), { keep }));
    }
    if (q.type === 'match') {
      const half = PAGE_W / 2;
      const head = { head: 1, cells: ['Cột A', q.answered ? 'Cột B ghép với' : 'Cột B (chưa ghép)'].map(t => ({ x: run(t, { b: 1, color: '334155' }), fill: 'F1F5F9' })) };
      blocks.push(keep => table([half, half], [head, ...(q.pairs || []).map(p => ({
        cells: [
          { x: p.a ? run(p.key ? `${p.key}. ` : '', { b: 1 }) + run(p.a) : run(q.answered ? '(không ghép)' : '', { i: 1, color: '64748B' }) },
          p.b ? { x: run(p.b, p.a && q.answered ? { b: 1, color: st.color } : {}), fill: p.a && q.answered ? st.fill : '' } : { x: run('Chưa ghép', { i: 1, color: '64748B' }) }
        ]
      }))], keep));
    } else if (q.type === 'sequences') {
      blocks.push(keep => table([800, PAGE_W - 800], (q.steps || []).map((s, i) => ({
        cells: [{ x: run(q.answered ? i + 1 : '•', { b: 1, color: st.color, size: 24 }), fill: st.fill, center: 1 }, { x: run(s) }]
      })), keep));
      if (!q.answered) blocks.push(keep => para('QMNote', run('Chưa có thứ tự đúng; các bước ghi theo lần hiển thị đã thu thập.', { i: 1, color: '64748B' }), { keep }));
    } else if (q.type !== 'fill') {
      (q.options || []).forEach((o, i) => blocks.push(keep => para('QMOption',
        (o.chosen ? mark(st) : run('☐', { sym: 1, color: '94A3B8' })) + run(`  ${letter(i)}.`, { b: 1, color: o.chosen ? st.color : '334155' }) + TAB + run(o.text, o.chosen ? { b: 1, color: st.color } : {}),
        { keep, fill: o.chosen ? st.fill : '' })));
    }
    const answer = q.type === 'fill' ? (q.blanks || []).filter(Boolean).join('  |  ')
      : q.type === 'match' || q.type === 'sequences' ? '' : (q.options || []).map((o, i) => o.chosen ? letter(i) : '').filter(Boolean).join(', ');
    if (answer) blocks.push(keep => para('QMAnswer', run('Đáp án: ', { b: 1, color: '334155' }) + run(answer, { b: 1, color: st.color }), { keep }));
    else if (!q.answered) blocks.push(keep => para('QMAnswer', run('Chưa có đáp án', { i: 1, color: '64748B' }), { keep }));
    (q.explain || []).forEach((line, i) => blocks.push(keep => para('QMExplain', (i ? '' : run('Giải thích. ', { b: 1 })) + run(line), { keep })));
    return blocks.map((b, i) => b(i < blocks.length - 1)).join('');
  }
  // Câu điền từ: đưa đáp án vào đúng chỗ trống khi số chỗ trống trong đề khớp số ô.
  function stemRuns(q, st) {
    const gap = /_{2,}|\.{4,}|…{2,}/g, text = String(q.question || '');
    if (q.type !== 'fill' || (text.match(gap) || []).length !== (q.blanks || []).length) return run(text, { b: 1 });
    const parts = text.split(gap), gaps = text.match(gap);
    return parts.map((t, i) => run(t, { b: 1 }) + (i < gaps.length ? (q.blanks[i] ? run(` ${q.blanks[i]} `, { b: 1, u: 1, color: st.color }) : run(gaps[i], { b: 1 })) : '')).join('');
  }

  // ---------- ảnh: { url, data: Uint8Array, ext: 'png'|'jpeg'|'gif', w, h } ----------
  function imageXml(img, alt, ctx) {
    let rid = ctx.media.get(img.url);
    if (!rid) {
      rid = `rIdImg${ctx.media.size + 1}`;
      ctx.media.set(img.url, rid);
      ctx.files.push({ name: `word/media/image${ctx.media.size}.${img.ext}`, data: img.data });
      ctx.rels.push(`<Relationship Id="${rid}" Type="${REL}/image" Target="media/image${ctx.media.size}.${img.ext}"/>`);
    }
    const w0 = (img.w || 400) * 9525, h0 = (img.h || 300) * 9525, k = Math.min(1, IMG_MAX_W / w0, IMG_MAX_H / h0);
    const cx = Math.max(1, Math.round(w0 * k)), cy = Math.max(1, Math.round(h0 * k)), id = ++ctx.drawings;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Hình ${id}" descr="${xml(alt)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Hình ${id}" descr="${xml(alt)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  // ---------- kiểu chữ ----------
  const FONT = '<w:rFonts w:ascii="Calibri" w:eastAsia="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>';
  const style = (id, name, pPr, rPr = '') => `<w:style w:type="paragraph" ${id.startsWith('QM') ? 'w:customStyle="1" ' : ''}w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${pPr}</w:pPr>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}</w:style>`;
  const size = n => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`;
  const STYLES = `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr>${FONT}${size(23)}<w:lang w:val="vi-VN" w:eastAsia="vi-VN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="80" w:line="269" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + style('Title', 'Title', '<w:spacing w:before="0" w:after="60"/>', `<w:b/><w:color w:val="1E3A8A"/>${size(44)}`)
    + style('Heading1', 'heading 1', '<w:keepNext/><w:pageBreakBefore/><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="1E3A8A"/></w:pBdr><w:spacing w:before="0" w:after="120"/><w:outlineLvl w:val="0"/>', `<w:b/><w:color w:val="1E3A8A"/>${size(34)}`)
    + style('QMSub', 'QM Subtitle', '<w:spacing w:before="0" w:after="160"/>', `<w:color w:val="475569"/>${size(21)}`)
    + style('QMMeta', 'QM Question Number', `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="CBD5E1"/></w:pBdr><w:tabs><w:tab w:val="right" w:pos="${PAGE_W}"/></w:tabs><w:spacing w:before="280" w:after="60"/>`)
    + style('QMStem', 'QM Question', '<w:keepLines/><w:spacing w:before="0" w:after="100"/>')
    + style('QMImage', 'QM Image', '<w:spacing w:before="60" w:after="120" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/>')
    + style('QMOption', 'QM Option', '<w:keepLines/><w:tabs><w:tab w:val="left" w:pos="964"/></w:tabs><w:spacing w:before="0" w:after="50"/><w:ind w:left="964" w:hanging="794"/>')
    + style('QMAnswer', 'QM Answer', '<w:spacing w:before="100" w:after="60"/>')
    + style('QMExplain', 'QM Explanation', '<w:keepLines/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="0" w:after="0"/><w:ind w:left="227"/>', `<w:color w:val="475569"/>${size(20)}`)
    + style('QMNote', 'QM Note', '<w:spacing w:before="40" w:after="60"/>', size(19))
    + style('QMCell', 'QM Table Cell', '<w:spacing w:before="0" w:after="0" w:line="252" w:lineRule="auto"/>', size(21))
    + '</w:styles>';

  const SMALL = `<w:rPr><w:color w:val="94A3B8"/>${size(17)}</w:rPr>`;
  const field = code => ['<w:fldChar w:fldCharType="begin"/>', `<w:instrText xml:space="preserve"> ${code} </w:instrText>`, '<w:fldChar w:fldCharType="separate"/>', '<w:t>1</w:t>', '<w:fldChar w:fldCharType="end"/>'].map(x => `<w:r>${SMALL}${x}</w:r>`).join('');

  // doc: { title, subtitle, topics: [{ name, questions: [{ type, typeLabel, id, question, status, statusLabel, answered, images, options, pairs, steps, blanks, explain }] }] }
  function build(doc) {
    const ctx = { media: new Map(), files: [], rels: [], drawings: 0 };
    const topics = (doc.topics || []).filter(t => t.questions?.length);
    const count = (qs, ...s) => qs.filter(q => s.includes(q.status)).length;
    const row = (name, qs, b) => ({
      cells: [
        { x: name },
        ...[[qs.length, '334155'], [count(qs, 'right'), STATUS.right.color], [count(qs, 'wrong'), STATUS.wrong.color], [count(qs, 'check'), STATUS.check.color], [count(qs, 'draft', 'none'), STATUS.none.color]]
          .map(([n, color]) => ({ x: run(n, { b, color }), center: 1 }))
      ]
    });
    const all = topics.flatMap(t => t.questions);
    const link = (t, i) => `<w:hyperlink w:anchor="chu_de_${i + 1}" w:history="1">${run(t.name, { color: '1D4ED8', u: 1 })}</w:hyperlink>`;
    const legend = [['right', 'Đúng'], ['wrong', 'Sai'], ['check', 'cần kiểm tra'], ['draft', 'đáp án tạm']].map(([k, t]) => mark(STATUS[k]) + run(` ${t}     `, { color: STATUS[k].color })).join('');
    const body = para('Title', run(doc.title)) + para('QMSub', run(doc.subtitle || ''))
      + table([PAGE_W - 5 * 1080, 1080, 1080, 1080, 1080, 1080], [
        { head: 1, cells: ['Chủ đề', 'Số câu', 'Đúng', 'Sai', 'Cần kiểm tra', 'Chưa rõ'].map((t, i) => ({ x: run(t, { b: 1, color: '334155', size: 20 }), fill: 'F1F5F9', center: i > 0 })) },
        ...topics.map((t, i) => row(link(t, i), t.questions)),
        ...(topics.length > 1 ? [row(run('Tổng', { b: 1 }), all, 1)] : [])
      ])
      + para('QMAnswer', run('Ký hiệu ở đáp án được chọn: ', { b: 1, color: '334155' }) + legend)
      + topics.map((t, i) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${i ? '' : '<w:pageBreakBefore w:val="0"/><w:spacing w:before="480" w:after="120"/>'}</w:pPr><w:bookmarkStart w:id="${i + 1}" w:name="chu_de_${i + 1}"/>${run(`Chủ đề ${i + 1}. ${t.name}`)}<w:bookmarkEnd w:id="${i + 1}"/></w:p>`
        + para('QMSub', run(`${t.questions.length} câu`), { keep: 1 }) + t.questions.map((q, n) => questionXml(q, n + 1, ctx)).join('')).join('');
    const document = `${HEAD}<w:document ${NS}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    const small = { color: '94A3B8', size: 17 };
    const xmlFiles = [
      ['[Content_Types].xml', `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${['png', 'jpeg', 'gif'].map(e => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('')}${[['document', 'document.main'], ['styles', 'styles'], ['settings', 'settings'], ['header1', 'header'], ['footer1', 'footer']].map(([f, t]) => `<Override PartName="/word/${f}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${t}+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`],
      ['word/document.xml', document],
      ['word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships">${[['Styles', 'styles', 'styles'], ['Settings', 'settings', 'settings'], ['Header', 'header', 'header1'], ['Footer', 'footer', 'footer1']].map(([id, t, f]) => `<Relationship Id="rId${id}" Type="${REL}/${t}" Target="${f}.xml"/>`).join('')}${ctx.rels.join('')}</Relationships>`],
      ['word/styles.xml', STYLES],
      ['word/settings.xml', `${HEAD}<w:settings ${NS}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`],
      ['word/header1.xml', `${HEAD}<w:hdr ${NS}><w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run(doc.title, small)}</w:p></w:hdr>`],
      ['word/footer1.xml', `${HEAD}<w:ftr ${NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('Trang ', small)}${field('PAGE')}${run(' / ', small)}${field('NUMPAGES')}</w:p></w:ftr>`]
    ];
    return Xlsx.zip([...xmlFiles.map(([name, text]) => ({ name, data: enc.encode(text) })), ...ctx.files]);
  }

  root.QuizDocx = { build };
  if (typeof module !== 'undefined') module.exports = root.QuizDocx;
})(typeof globalThis !== 'undefined' ? globalThis : this);
