import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import crypto from 'node:crypto';
import canonicalize from 'canonicalize';
import { validateCandidateChain as strict } from './reference-chain-validation.mjs';
import { validateCandidateChain as fast, extendValidatedCandidate, compareValidatedCandidates, findCommonAncestorHeight } from './genesis-v4-chain-validation.mjs';
import { validateBlockConsensus, replayConsensusSequence } from './genesis-v4-consensus.mjs';
import { verifyIndependentChain } from './genesis-v4-independent-verifier.mjs';
import { createDifficultyTracker } from './incremental-difficulty.mjs';
import { createInitialState } from './genesis-v4-state.mjs';
import { calculateStateRoot, requiresStateRoot } from './genesis-v4-state-root.mjs';
import { calculateTransactionRoot, validateBlockTransactions } from './genesis-v4-block-transactions.mjs';
import { calculateBlockHash, hasValidProof } from './genesis-v4-miner.mjs';
import { transactionId } from './genesis-v4-transaction.mjs';
import { CONSENSUS_ACTIVATION_HEIGHT as activation } from './genesis-v4-upgrade-activation.mjs';
const genesis=JSON.parse(fs.readFileSync(new URL('./genesis-v4-testnet-genesis.json',import.meta.url)));
const keys=crypto.generateKeyPairSync('ed25519');
const raw=keys.publicKey.export({format:'der',type:'spki'}).subarray(-32);
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const payload='TGEN4'+sha(raw).slice(0,40).toUpperCase();
const miner=payload+sha(Buffer.from(payload,'ascii')).slice(0,8).toUpperCase();
function sign(nonce) {
  const tx={version:4,chainId:genesis.header.chainId,sender:miner,senderPublicKey:raw.toString('hex').toUpperCase(),recipient:genesis.header.miner,amountUnits:'25',feeUnits:'1',nonce,timestamp:genesis.header.timestamp+1};
  return {...tx,signature:crypto.sign(null,Buffer.concat([Buffer.from('GENESIS-V4-TX-SIGN'),Buffer.from([0]),Buffer.from(canonicalize(tx))]),keys.privateKey).toString('hex')};
}
function mine(b) {
  for(let i=0;i<1000000;i++) {b.header.nonce=i;b.blockHash=calculateBlockHash(b.header);if(hasValidProof(b.blockHash,b.header.difficulty))return b;}
  throw Error('Synthetic proof search exhausted');
}
function build(height) {
  const chain=[structuredClone(genesis)], tracker=createDifficultyTracker();tracker.append(chain[0].header);
  let state=createInitialState();
  for(let i=1;i<=height;i++) {
    const txs=i===2?[sign(1)]:i===activation?[sign(2)]:[];
    const header={...genesis.header,miner,index:i,previousHash:chain.at(-1).blockHash,timestamp:chain.at(-1).header.timestamp+300000,difficulty:tracker.expected(),transactionRoot:calculateTransactionRoot(txs.map(transactionId)),nonce:0};
    state=validateBlockTransactions({header,transactions:txs},state).state;
    if(requiresStateRoot(i))header.stateRoot=calculateStateRoot(state);
    const block=mine({header,transactions:txs});tracker.append(header);chain.push(block);
  }
  return chain;
}
const chain=build(activation+20);
const input=c=>({genesis:c[0],blocks:c.slice(1)});
const run=(fn,c)=>fn(input(c));
function agree(c) {
  const a=run(strict,c), b=run(fast,c), d=verifyIndependentChain(c);
  assert.deepEqual(b,a);
  for(const k of ['height','tipHash','cumulativeWork','state'])assert.deepEqual(b[k],d[k]);
  return b;
}
function rejectBoth(c,pattern) {for(const fn of [strict,fast])assert.throws(()=>run(fn,c),pattern);}
test('Genesis-only result and exact frozen genesis rejection',()=>{
  const a=run(strict,chain.slice(0,1)), b=run(fast,chain.slice(0,1)), d=verifyIndependentChain(chain.slice(0,1));
  assert.deepEqual(a,b);assert.equal(b.cumulativeWork,0n);assert.equal(b.tipHash,d.tipHash);
  // Existing genesis-only state representations differ by an empty nonces map.
  assert.deepEqual({...b.state,nonces:b.state.nonces??{}},d.state);
  const bad=structuredClone(genesis);bad.header.nonce++;
  rejectBoth([bad],/frozen network hash/);
});
test('Full replay through activation 1941: all blocks, signed transfers, state and work match',()=>{
  assert.equal(activation,1941);const r=agree(chain);assert.equal(r.state.nonces[miner],2);
});
test('Reject a valid-PoW block with incorrect difficulty or state root',()=>{
  const prefix=chain.slice(0,22);const bad=structuredClone(chain[22]);bad.header.difficulty=bad.header.difficulty+1;mine(bad);rejectBoth([...prefix,bad],/difficulty/);
  const root=structuredClone(chain[22]);root.header.stateRoot='0'.repeat(64);mine(root);rejectBoth([...prefix,root],/state root mismatch/);
});
test('Reject invalid signature even with matching Merkle root and valid proof',()=>{
  const bad=structuredClone(chain[2]);const tx=bad.transactions[0];tx.signature=(tx.signature[0]==='0'?'1':'0')+tx.signature.slice(1);bad.header.transactionRoot=calculateTransactionRoot([transactionId(tx)]);mine(bad);rejectBoth([chain[0],chain[1],bad],/signature/i);
});
test('Strict public block validator cannot bypass historical difficulty using injected options',()=>{
  const prefix=structuredClone(chain.slice(0,22));const parentState=run(strict,prefix).state;prefix[1].header.difficulty=9;
  assert.throws(()=>validateBlockConsensus({block:chain[22],parentBlock:prefix.at(-1),parentState,chainHistory:prefix,expectedDifficulty:chain[22].header.difficulty}),/historical difficulty/);
});
test('Branch isolation, immutable results, and validated-candidate provenance',()=>{
  const prefix=chain.slice(0,24);const alternate=structuredClone(chain[24]);alternate.header.timestamp++;mine(alternate);
  const a=agree(chain.slice(0,25)),b=agree([...prefix,alternate]);assert.equal(findCommonAncestorHeight(a,b),23);
  assert.equal(compareValidatedCandidates(a,b),a.tipHash<b.tipHash?1:-1);
  assert.throws(()=>{a.chain[1].header.timestamp=0;},TypeError);
  assert.throws(()=>compareValidatedCandidates(replayConsensusSequence(input(prefix)),a),/not been independently validated/);
  assert.throws(()=>fast({...input(chain.slice(0,3)),maxBlocks:1}),/block limit/);
});
test('10,000 full blocks: replay benchmark with exact output comparison',()=>{
  const large=build(10000);const start=performance.now();const a=run(strict,large);const middle=performance.now();const b=run(fast,large);const end=performance.now();assert.deepEqual(a,b);
  console.log(JSON.stringify({height:10000,strictReplayMs:middle-start,incrementalReplayMs:end-middle,speedup:(middle-start)/(end-middle)}));
});


test('extension: exact replay parity across activation and signed transfers',()=>{
  let parent=run(fast,chain.slice(0,activation-2));
  for (let i=activation-2;i<chain.length;i++) {
    const old=parent;
    const {candidate,execution}=extendValidatedCandidate(parent,chain[i]);
    assert.equal(execution.blockHash,chain[i].blockHash);
    assert.equal(candidate.chain[0],old.chain[0]);
    assert.equal(old.height,i-1);
    parent=candidate;
  }
  assert.deepEqual(parent,agree(chain));
});
test('extension: reject forged parents and invalid blocks without changing parent',()=>{
  const p=run(fast,chain.slice(0,22));
  const old=structuredClone(p);
  assert.throws(()=>extendValidatedCandidate(structuredClone(p),chain[22]),/Unverified/);
  assert.throws(()=>extendValidatedCandidate({...p,state:{...p.state,totalSupply:'0'}},chain[22]),/Unverified/);
  const bad=structuredClone(chain[22]);bad.header.difficulty++;mine(bad);
  assert.throws(()=>extendValidatedCandidate(p,bad),/difficulty/);
  const root=structuredClone(chain[22]);root.header.stateRoot='0'.repeat(64);mine(root);
  assert.throws(()=>extendValidatedCandidate(p,root),/state root/);
  assert.throws(()=>extendValidatedCandidate(p,chain[23]));
  assert.deepEqual(p,old);
  assert.deepEqual(extendValidatedCandidate(p,chain[22]).candidate,run(strict,chain.slice(0,23)));
});
test('extension: invalid signed transfer rejected and input mutation cannot change history',()=>{
  const p=run(fast,chain.slice(0,2));
  const bad=structuredClone(chain[2]);const tx=bad.transactions[0];tx.signature=(tx.signature[0]==='0'?'1':'0')+tx.signature.slice(1);bad.header.transactionRoot=calculateTransactionRoot([transactionId(tx)]);mine(bad);
  assert.throws(()=>extendValidatedCandidate(p,bad),/signature/i);
  const input=structuredClone(chain[2]);const c=extendValidatedCandidate(p,input).candidate;input.header.timestamp=0;input.transactions[0].nonce=999;
  assert.deepEqual(c,run(strict,chain.slice(0,3)));
  assert.throws(()=>{c.state.balances[miner]='0';},TypeError);
});
test('extension: independent branches and configured height ceiling',()=>{
  const p=run(fast,chain.slice(0,24));const other=structuredClone(chain[24]);other.header.timestamp++;mine(other);
  const a=extendValidatedCandidate(p,chain[24]).candidate,b=extendValidatedCandidate(p,other).candidate;
  assert.deepEqual(a,run(strict,chain.slice(0,25)));assert.deepEqual(b,run(strict,[...chain.slice(0,24),other]));
  assert.equal(findCommonAncestorHeight(a,b),23);assert.equal(compareValidatedCandidates(a,b),a.tipHash<b.tipHash?1:-1);
  const limited=fast({...input(chain.slice(0,2)),maxBlocks:1});assert.throws(()=>extendValidatedCandidate(limited,chain[2]),/block limit/);
});
test('extension: 10,000-block cached append benchmark with replay parity',()=>{
  const large=build(10000);const prefix=large.slice(0,-1);const p=run(fast,prefix);
  let t=performance.now();const candidate=extendValidatedCandidate(p,large.at(-1)).candidate;const appendMs=performance.now()-t;
  t=performance.now();const full=run(fast,large);const replayMs=performance.now()-t;
  assert.deepEqual(candidate,full);console.log(JSON.stringify({height:10000,appendMs,replayMs,speedup:replayMs/appendMs}));
});
