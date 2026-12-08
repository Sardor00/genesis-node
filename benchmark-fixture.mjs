import fs from 'node:fs';
import crypto from 'node:crypto';
import canonicalize from 'canonicalize';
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

export {build};
