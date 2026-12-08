import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GenesisNode } from './genesis-v4-node.mjs';
import { mineNextBlock } from './genesis-v4-miner.mjs';
import { validateCandidateChain } from './genesis-v4-chain-validation.mjs';
import { verifyIndependentChain } from './genesis-v4-independent-verifier.mjs';
import { reorganizeToCandidate as legacyReorg } from './legacy-genesis-v4-reorganization.mjs';
import { syncFromSecurePeer } from './genesis-v4-secure-peer-service.mjs';
const genesisFile=new URL('./genesis-v4-testnet-genesis.json',import.meta.url).pathname;
const genesisValidator=new URL('./genesis-v4-validate.mjs',import.meta.url).pathname;
const genesis=JSON.parse(fs.readFileSync(genesisFile));
const base=genesis.header.timestamp+600000;
const limit=120000;
const miner=genesis.header.miner;
function fixture(t,offset=1,localCount=1,remoteCount=3,futureLimitMs=limit){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gen-v4-future-lab-'));
  let localTime=base;
  const nodes=[];
  t.after(()=>{for(const n of nodes.reverse()) n.close();fs.rmSync(root,{recursive:true,force:true});});
  function make(name,now){
    const directory=path.join(root,name);
    const node=new GenesisNode({directory,genesisFile,genesisValidator,now,futureLimitMs,generationMode:true,mempoolOptions:{storagePath:path.join(directory,'mempool.json')}});
    nodes.push(node);node.initialize();return node;
  }
  const local=make('local',()=>localTime);
  const remote=make('remote',()=>base+futureLimitMs+10000);
  for(let i=0;i<localCount;i++) mineNextBlock(local,{miner,timestamp:base-1000+i});
  for(let i=0;i<remoteCount;i++) mineNextBlock(remote,{miner,timestamp:base+futureLimitMs+offset-remoteCount+1+i});
  return {local,remote,blocks:remote.chainHistory.slice(1),advance:n=>{localTime+=n;}};
}
function snapshot(node){
  return {status:node.getStatus(),state:structuredClone(node.state),pointer:fs.readFileSync(node.generationStorage.activePointerFile,'utf8'),queue:[...node.deferredBlocks],mempool:fs.readFileSync(path.join(node.directory,'mempool.json'),'utf8')};
}
test('Legacy reorganization could commit a valid higher-work future branch; historical replay remains clock independent',t=>{
  const {local,remote,blocks}=fixture(t);
  const candidate=validateCandidateChain({genesis,blocks});
  assert.equal(verifyIndependentChain([genesis,...blocks]).tipHash,candidate.tipHash);
  let commits=0;
  const result=legacyReorg({current:local.validatedChain,candidate,storage:{commitGeneration(){commits++;return {generationId:'mock'};}},recoveryTime:base});
  assert.equal(result.switched,true);assert.equal(commits,1);
  assert.equal(candidate.tipHash,remote.getStatus().lastBlockHash);
});
test('One millisecond beyond cutoff defers winning branch without durable or in-memory change; retry succeeds',t=>{
  const {local,remote,blocks,advance}=fixture(t);
  const before=snapshot(local);
  const result=local.reorganizeChain(blocks);
  assert.equal(result.switched,false);assert.equal(result.deferred,true);assert.equal(result.reason,'FUTURE_BRANCH');assert.equal(result.eligibleAt,base+1);
  assert.deepEqual(snapshot(local),before);
  advance(1);
  assert.equal(local.reorganizeChain(blocks).switched,true);
  assert.deepEqual(local.state,remote.state);
  assert.equal(local.getStatus().lastBlockHash,remote.getStatus().lastBlockHash);
  assert.equal(local.generationStorage.loadActiveGeneration().tipHash,remote.getStatus().lastBlockHash);
});
test('Exact configured future cutoff is inclusive, including a nondefault limit',t=>{
  const {local,remote,blocks}=fixture(t,0,1,3,60000);
  assert.equal(local.reorganizeChain(blocks).switched,true);
  assert.deepEqual(local.state,remote.state);
});
test('Lower-work future branch stays rejected without misleading deferral or changes',t=>{
  const {local,blocks}=fixture(t,1,3,2);
  const before=snapshot(local);const result=local.reorganizeChain(blocks);
  assert.equal(result.switched,false);assert.equal(result.reason,'LOWER_CUMULATIVE_WORK');assert.notEqual(result.deferred,true);assert.deepEqual(snapshot(local),before);
});
test('Invalid future branch fails consensus rather than being classified as deferred',t=>{
  const {local,blocks}=fixture(t);const before=snapshot(local);
  const invalid=structuredClone(blocks);invalid.at(-1).blockHash='f'.repeat(64);
  assert.throws(()=>local.reorganizeChain(invalid));assert.deepEqual(snapshot(local),before);
});
test('Secure synchronization reports deferred fork and retries successfully after eligibility',async t=>{
  const {local,remote,advance}=fixture(t);
  const connection={async request({method,path}){assert.equal(method,'GET');if(path==='/v1/status')return remote.getStatus();const m=path.match(/^\/v1\/(block-hash|blocks)\/(\d+)$/);assert(m);const h=Number(m[2]);const block=remote.chainHistory[h];assert(block);return m[1]==='block-hash'?{height:h,blockHash:block.blockHash}:structuredClone(block);}};
  const before=snapshot(local);const result=await syncFromSecurePeer(local,connection);
  assert.equal(result.synchronized,false);assert.equal(result.deferred,true);assert.equal(result.switched,false);assert.equal(result.eligibleAt,base+1);assert.deepEqual(result.results,[]);assert.deepEqual(snapshot(local),before);
  advance(1);const retry=await syncFromSecurePeer(local,connection);assert.equal(retry.synchronized,true);assert.equal(retry.switched,true);assert.equal(local.getStatus().lastBlockHash,remote.getStatus().lastBlockHash);
});
