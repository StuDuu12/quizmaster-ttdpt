const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../extension/scan-policy.js');

test('cycle rest can be shortened from its original start time',()=>{
  const state={wakeAt:900000,wakeStartedAt:0,wakeKind:'cycle',blockedUntil:0,settings:{}};
  P.applyRestSettings(state,{cycleRestMs:120000,continuous:true},300000);
  assert.equal(state.wakeAt,300000);
  assert.equal(state.settings.cycleRestMs,120000);
});
test('unchanged cycle settings retain the remaining saved rest',()=>{
  const state={wakeAt:900000,wakeStartedAt:0,wakeKind:'cycle',settings:{cycleRestMs:900000}};
  P.applyRestSettings(state,{cycleRestMs:900000,continuous:true},100000);
  assert.equal(state.wakeAt,900000);
});
test('disabling cycles ends only a known cycle rest and preserves server cooldown',()=>{
  const state={wakeAt:900000,wakeStartedAt:0,wakeKind:'cycle',blockedUntil:1000000,settings:{}};
  P.applyRestSettings(state,{cycleRestMs:60000,continuous:false},100000);
  assert.equal(state.wakeAt,100000);
  assert.equal(state.blockedUntil,1000000);
});
test('server and unclassified legacy waits cannot be shortened by cycle controls',()=>{
  for(const kind of ['request','legacy']) {
    const state={wakeAt:900000,wakeKind:kind,blockedUntil:900000,settings:{}};
    P.applyRestSettings(state,{cycleRestMs:60000,continuous:false},100000);
    assert.equal(state.wakeAt,900000);
    assert.equal(state.blockedUntil,900000);
  }
});
