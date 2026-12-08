const {test} = require('node:test');
const assert = require('node:assert/strict');
const Q = require('../extension/quiz-core.js');
const real = 'https://learning2ne1.com/view/luyentap.php';
const testSite = 'https://test.learning2ne1.com/view/show_score_lt.html';

test('banks partition answers and raw copies without mixing source sites', () => {
  const main = {questionId:'7',question:'Same question',type:'fill',sourceUrl:real,answer:''};
  const answered = {...main,sourceUrl:testSite,answer:'Answer',answerStatus:'verified'};
  const parts = Q.splitBanks([answered], [Q.toRaw(answered),main]);
  assert.equal(parts.answered.length,1);
  assert.equal(parts.unanswered.length,1);
  assert.equal(Q.siteOf(parts.answered[0]),'test');
  assert.equal(Q.siteOf(parts.unanswered[0]),'real');
  assert.equal(parts.all.length,2);
});

test('an answer removes its raw mirror from unanswered view while partial stays explicit', () => {
  const verified={questionId:'1',question:'A',type:'fill',sourceUrl:real,answer:'x',answerStatus:'verified'};
  const partial={questionId:'2',question:'B',type:'match',sourceUrl:testSite,answer:'One pair',answerStatus:'partial'};
  const parts=Q.splitBanks([verified,partial],[Q.toRaw(verified),Q.toRaw(partial)]);
  assert.equal(parts.unanswered.length,0);
  assert.deepEqual(parts.answered.map(Q.answerState),['verified','partial']);
});

test('unknown provenance is retained separately and empty answers are missing', () => {
  const unknown={questionId:'8',question:'Unknown',type:'fill',answer:'',answerStatus:'verified'};
  const known={...unknown,sourceUrl:testSite,answer:'yes'};
  const parts=Q.splitBanks([known],[unknown]);
  assert.equal(parts.unanswered.length,1);
  assert.equal(Q.siteOf(parts.unanswered[0]),'unknown');
  assert.equal(Q.siteOf({sourceUrl:'https://test.learning2ne1.com.evil.example/'}),'unknown');
  assert.equal(Q.answerState({answer:'Bỏ trống',answerStatus:'verified'}),'missing');
  assert.equal(Q.answerState({answer:'Bỏ trống',correctAnswers:['Bỏ trống'],answerStatus:'verified'}),'missing');
  const preparedRaw=Q.rawBankFrom([known],[unknown]);
  assert.equal(Q.splitBanks(Q.bankFrom([known]),preparedRaw).unanswered.length,1);
  assert.equal(Object.keys(Q.bankFrom([unknown],[known])).length,2);
});

test('answer allocation retains source columns from raw capture and labels export kind', () => {
  const question={questionId:'match',question:'Match',type:'match',sourceUrl:real};
  const raw={...question,matchData:{colA:[{key:'a',text:'A'}],colB:[{key:'1',text:'B'}],pairs:[]}};
  const partial={...question,answer:'One pair',answerStatus:'partial',matchData:{colA:[],colB:[],pairs:[]}};
  const parts=Q.splitBanks([partial],[raw]);
  assert.equal(parts.answered[0].matchData.colA.length,1);
  assert.equal(parts.answered[0].collectionKind,'answered');
  assert.equal(parts.unanswered.length,0);
});
