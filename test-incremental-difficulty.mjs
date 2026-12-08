import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { createDifficultyTracker } from './incremental-difficulty.mjs';
import { calculateExpectedDifficulty as baseline } from './genesis-v4-difficulty.mjs';
import { CONSENSUS_ACTIVATION_HEIGHT as activation } from './genesis-v4-upgrade-activation.mjs';
const genesis = {index:0,timestamp:1795046400000,difficulty:8};
function init(){const t=createDifficultyTracker(); t.append(genesis);return t;}
function step(t,i,previous,interval){return {index:i,timestamp:previous+interval,difficulty:t.expected()};}
test('GENESIS V4 production activation is unchanged',()=>assert.equal(activation,1941));
test('Every height matches strict original across activation, variable intervals and retarget boundaries',()=>{
  const t=init(), history=[{header:{...genesis}}];
  for(let i=1;i<=2100;i++){
    assert.equal(t.expected(),baseline(history,i),`height ${i}`);
    const interval=[1000,300000,900000,150000,600000][Math.floor(i/20)%5];
    const h=step(t,i,history.at(-1).header.timestamp,interval);t.append(h);history.push({header:h});
  }
});
test('Reject invalid height, timestamp and difficulty without advancing tracker',()=>{
  const t=init(); const h={index:1,timestamp:genesis.timestamp+1,difficulty:8};
  for(const bad of [{...h,index:2},{...h,timestamp:genesis.timestamp},{...h,timestamp:NaN},{...h,difficulty:9}]){
    assert.throws(()=>t.append(bad));assert.equal(t.height,0);assert.equal(t.retainedHeaders,1);
  }
  t.append(h);assert.equal(t.height,1);
});
test('Caller mutation cannot alter retained history; separate branches independent',()=>{
  const a=init(),b=init();let ts=genesis.timestamp;
  for(let i=1;i<=10;i++){const h=step(a,i,ts,1000);ts=h.timestamp;a.append(h);h.timestamp=0;h.difficulty=20;}
  assert.equal(a.expected(),9);assert.equal(b.expected(),8);assert.equal(b.height,0);
});
test('100,000 synthetic headers: bounded memory and sampled strict parity',()=>{
  const t=init(),history=[{header:{...genesis}}];
  for(let i=1;i<=100000;i++){
    if(i%1000===0 || Math.abs(i-activation)<=1)assert.equal(t.expected(),baseline(history,i),`height ${i}`);
    const interval=[1000,300000,900000][Math.floor(i/100)%3];
    const h=step(t,i,history.at(-1).header.timestamp,interval);t.append(h);history.push({header:h});
    assert(t.retainedHeaders<=11);
    if([1000,10000,100000].includes(i)){
      const n=30;
      let start=performance.now();for(let j=0;j<n;j++)assert.equal(baseline(history,i+1),t.expected());
      const strict=(performance.now()-start)/n;
      start=performance.now();for(let j=0;j<n;j++)t.expected();
      const incremental=(performance.now()-start)/n;
      console.log(JSON.stringify({syntheticHeight:i,strictLookupMs:strict,trackerLookupMs:incremental,retainedHeaders:t.retainedHeaders}));
    }
  }
  assert.equal(t.expected(),baseline(history,100001));
  assert.equal(t.height,100000);
});
