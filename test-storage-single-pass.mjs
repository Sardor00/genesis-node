import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {GenesisGenerationStorage as Storage} from './genesis-v4-generation-storage.mjs';
import {GenesisGenerationStorage as Reference} from './reference-generation-storage.mjs';
// Synthetic objects exercise storage integrity, not blockchain consensus.
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(t, height=12, Type=Storage){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gen-v4-disk-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const storage=new Type(root); const blocks=[];
 for(let i=0;i<=height+1;i++){const header={index:i,previousHash:blocks.at(-1)?.blockHash??'0'.repeat(64),timestamp:i};blocks.push({header,blockHash:hash(header),transactions:[]});}
 const input=(h)=>({blocks:blocks.slice(0,h+1),state:{height:h},metadata:{chainId:'TEST'},cumulativeWork:BigInt(h)});
 storage.commitGeneration(input(height));
 const file=i=>path.join(storage.objectsDirectory,blocks[i].blockHash+'.json');
 return {storage,blocks,input,file,height,pointer:()=>fs.readFileSync(storage.activePointerFile,'utf8')};
}
function reads(storage,fn){const orig=fs.readFileSync;let n=0;fs.readFileSync=function(file,...args){if(typeof file==='string'&&file.startsWith(storage.objectsDirectory+path.sep))n++;return orig.call(this,file,...args);};try{const start=performance.now();fn();return {reads:n,ms:performance.now()-start};}finally{fs.readFileSync=orig;}}
test('storage: single historical object pass, exact disk parity with original',t=>{const a=fixture(t,200),b=fixture(t,200,Reference);const old=reads(b.storage,()=>{b.storage.loadActiveGeneration();b.storage.commitGeneration(b.input(201));});const fast=reads(a.storage,()=>{const expectedActive=a.storage.loadActiveGenerationSummary();a.storage.commitGeneration({...a.input(201),expectedActive});});assert.equal(old.reads,402);assert.equal(fast.reads,201);const x=a.storage.loadActiveGeneration(),y=b.storage.loadActiveGeneration();for(const k of ['blocks','state','metadata','height','tipHash','cumulativeWork'])assert.deepEqual(x[k],y[k]);console.log(JSON.stringify({historicalObjects:201,original:old,candidate:fast}));});
test('storage: missing historical object is not silently recreated',t=>{const f=fixture(t);const p=f.pointer(),expectedActive=f.storage.loadActiveGenerationSummary();fs.unlinkSync(f.file(3));assert.throws(()=>f.storage.commitGeneration({...f.input(13),expectedActive}),/Missing historical block object/);assert.equal(f.pointer(),p);assert(!fs.existsSync(f.file(3)));});
test('storage: changed historical object with recalculated checksum rejected',t=>{const f=fixture(t);const p=f.pointer(),expectedActive=f.storage.loadActiveGenerationSummary();const record=JSON.parse(fs.readFileSync(f.file(3)));record.payload.extra=true;record.checksum=hash(record.payload);fs.writeFileSync(f.file(3),JSON.stringify(record));assert.throws(()=>f.storage.commitGeneration({...f.input(13),expectedActive}),/Historical object checksum mismatch/);assert.equal(f.pointer(),p);});
test('storage: modified candidate history rejected even if tip is unchanged',t=>{const f=fixture(t);const expectedActive=f.storage.loadActiveGenerationSummary(),p=f.pointer(),input=structuredClone(f.input(13));input.blocks[3].extra=true;assert.throws(()=>f.storage.commitGeneration({...input,expectedActive}),/Historical block checksum mismatch/);assert.equal(f.pointer(),p);});
test('storage: stale summary cannot publish a new generation',t=>{const f=fixture(t);const expectedActive=f.storage.loadActiveGenerationSummary();f.storage.commitGeneration(f.input(12));const p=f.pointer();assert.throws(()=>f.storage.commitGeneration({...f.input(13),expectedActive}),/Stale active generation/);assert.equal(f.pointer(),p);});
test('storage: injected precommit failure keeps pointer; retry and restart recover',t=>{const f=fixture(t);const expectedActive=f.storage.loadActiveGenerationSummary(),p=f.pointer();f.storage.fault=point=>{if(point==='state-written')throw Error('fault');};assert.throws(()=>f.storage.commitGeneration({...f.input(13),expectedActive}),/fault/);assert.equal(f.pointer(),p);f.storage.fault=()=>{};f.storage.commitGeneration({...f.input(13),expectedActive});assert.equal(new Storage(f.storage.directory).loadActiveGeneration().height,13);});
test('storage: postcommit fault is uncertain and full reload recovers committed generation',t=>{const f=fixture(t);const expectedActive=f.storage.loadActiveGenerationSummary();f.storage.fault=point=>{if(point==='active-pointer-committed')throw Error('fault');};assert.throws(()=>f.storage.commitGeneration({...f.input(13),expectedActive}),{code:'GENESIS_COMMIT_UNCERTAIN'});assert.equal(new Storage(f.storage.directory).loadActiveGeneration().height,13);});
