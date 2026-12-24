const test = require('node:test');
const assert = require('node:assert/strict');
const { unzip } = require('../extension/xlsx.js');
const { build } = require('../extension/docx.js');

const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const img = { url: 'https://x/a.png', data: PNG, ext: 'png', w: 2000, h: 500 };
const base = { typeLabel: '', statusLabel: '', answered: true, images: [] };
async function render(...topics) {
  const files = await unzip(build({ title: 'T', subtitle: '', topics }));
  return { files, doc: new TextDecoder().decode(files.get('word/document.xml')) };
}
const plain = s => s.replace(/<[^>]+>/g, '');

test('docx: options get A, B, C letters and the answer is ticked by status', async () => {
  const q = { ...base, type: 'multiplechoice', question: 'a < b & "c"\u0001', options: [{ text: 'x' }, { text: 'y', chosen: true }, { text: 'z', chosen: true }] };
  const right = plain((await render({ name: 'N', questions: [{ ...q, status: 'right' }] })).doc);
  assert.ok(right.includes('a &lt; b &amp; &quot;c&quot;'));
  assert.ok(!right.includes('\u0001'), 'control characters make Word refuse the file');
  assert.ok(right.includes('☐  A.x') && right.includes('☑  B.y') && right.includes('☑  C.z'));
  assert.ok(right.includes('Đáp án: B, C'));
  const wrong = plain((await render({ name: 'N', questions: [{ ...q, status: 'wrong' }] })).doc);
  assert.ok(wrong.includes('☒  B.y'));
});

test('docx: fill, match and sequences show their answers in place', async () => {
  const { doc } = await render({ name: 'N', questions: [
    { ...base, status: 'right', type: 'fill', question: 'Một ____ hai ____', blanks: ['p', 'q'] },
    { ...base, status: 'draft', type: 'match', question: 'm', pairs: [{ key: 'a', a: 'A1', b: 'B2' }, { a: '', b: 'thừa' }] },
    { ...base, status: 'right', type: 'sequences', question: 's', steps: ['s1', 's2'] },
    { ...base, status: 'none', type: 'sequences', answered: false, question: 's', steps: ['s1', 's2'] }
  ] });
  const t = plain(doc);
  assert.ok(t.includes('Một  p  hai  q ') && t.includes('Đáp án: p  |  q'));
  assert.ok(t.includes('a. A1B2') && t.includes('(không ghép)thừa'));
  assert.ok(t.includes('1s12s2') && t.includes('Chưa có thứ tự đúng'));
});

test('docx: topics are separate sections with their own numbering, images are stored once', async () => {
  const q = { ...base, status: 'right', type: 'fill', question: 'q', blanks: ['z'], images: [img] };
  const { files, doc } = await render({ name: 'Một', questions: [q, q] }, { name: 'Hai', questions: [{ ...q, images: [{ url: 'https://x/hong.png' }] }] }, { name: 'Trống', questions: [] });
  assert.equal((doc.match(/w:val="Heading1"/g) || []).length, 2);
  assert.equal((plain(doc).match(/Câu 1 /g) || []).length, 2);
  assert.equal([...files.keys()].filter(n => n.startsWith('word/media/')).length, 1);
  assert.equal((doc.match(/r:embed="rIdImg1"/g) || []).length, 2);
  assert.ok(doc.includes('cx="5040000" cy="1260000"'), 'wide images shrink to 14 cm and keep their ratio');
  assert.ok(plain(doc).includes('Không tải được ảnh: https://x/hong.png'));
});
