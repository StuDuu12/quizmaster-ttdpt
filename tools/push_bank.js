// Đẩy ngân hàng trên ổ đĩa (question_bank.json + raw_question_bank.json) lên Kho nhóm. Dùng: node tools/push_bank.js <mã-nhóm>
// URL và khóa publishable lấy từ web_config.json (do build_web.py tạo). KHÔNG dùng khóa secret.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
globalThis.QuizCore = require('../extension/quiz-core.js');
const S = require('../extension/sync.js');
const Q = QuizCore;
const group = process.argv[2];
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'web_config.json'), 'utf8'));
const settings = { enabled: true, url: cfg.url, anonKey: cfg.anonKey, group };
const bad = S.validate(settings);
if (bad) { console.error(bad); process.exit(1); }
const readJson = f => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []);
const db = { raw: Q.rawBankFrom({}, readJson(path.join(root, 'raw_question_bank.json'))), bank: Q.bankFrom({}, readJson(path.join(root, 'question_bank.json'))), answers: {}, state: {} };
const store = {
  getState: async () => db.state, setState: async s => { db.state = s; },
  read: async () => ({ raw: db.raw, bank: db.bank, answers: db.answers }),
  apply: async ({ newRaw, newAnswers }) => { db.raw = Q.rawBankFrom(db.raw, newRaw.map(Q.toRaw)); Object.assign(db.answers, newAnswers); }
};
(async () => {
  await S.check(settings);
  const all = Q.splitBanks(db.bank, db.raw).all;
  console.log(`Trên ổ đĩa: ${all.length} câu (${all.filter(q => Q.answerValueOf(q)).length} có đáp án máy chủ).`);
  const r = await S.run(settings, store);
  console.log(`Đồng bộ xong: kéo ${r.pulled}, đẩy ${r.pushed} dòng.`);
})().catch(e => { console.error('Lỗi:', e.message); process.exit(1); });
