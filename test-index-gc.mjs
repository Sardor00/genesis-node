import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {GenesisGenerationStorage as Storage} from './genesis-v4-generation-storage.mjs';
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
function fixture(t,h=6,chunkedIndex=true){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gen-index-gc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const s=new Storage(dir,{chunkedIndex}); const blocks=[];
 for(let i=0;i<=h+5;i++){const header={index:i,previousHash:blocks.at(-1)?.blockHash??'0'.repeat(64),timestamp:i};blocks.push({header,blockHash:hash(header),transactions:[]});}
 const input=(height,chain=blocks)=>({blocks:chain.slice(0,height+1),state:{height},metadata:{chainId:'TEST'},cumulativeWork:BigInt(height)});
 const append=(height,store=s)=>store.commitGeneration({...input(height),expectedActive:store.loadActiveGenerationSummary()});
 const pointer=()=>fs.readFileSync(s.activePointerFile,'utf8');
 const manifest=()=>read(path.join(dir,'generations',JSON.parse(pointer()).payload.generationId,'manifest.json')).payload;
 const files=()=>fs.readdirSync(s.indexDirectory).sort();
 const generations=()=>fs.readdirSync(s.generationsDirectory).filter(n=>!n.startsWith('.')).sort();
 const chunk=ref=>path.join(s.indexDirectory,ref+'.json');
 s.commitGeneration(input(h));return {s,dir,blocks,input,append,pointer,manifest,files,generations,chunk};
}
test('gc: removes obsolete tails but preserves both retained generations and restart',t=>{const f=fixture(t);const old=f.manifest().indexRoot.payload.chunks[0];f.append(7);const prev=f.manifest().indexRoot.payload.chunks[0];f.append(8);const active=f.manifest().indexRoot.payload.chunks[0];const before=f.pointer();const state=f.s.loadActiveGeneration();const r=f.s.pruneIndexChunks();assert.equal(r.status,'COMPLETE');assert.deepEqual(r.removed,[old+'.json']);assert(fs.existsSync(f.chunk(prev)));assert(fs.existsSync(f.chunk(active)));assert.equal(f.pointer(),before);assert.deepEqual(new Storage(f.dir).loadActiveGeneration(),state);assert.deepEqual(f.s.pruneIndexChunks().removed,[]);});
test('gc: sealed chunks and retained fork survive, obsolete fork removed only after retention expires',t=>{const f=fixture(t,512);const sealed=f.manifest().indexRoot.payload.chunks[0];const old=f.manifest().indexRoot.payload.chunks[1];const branch=structuredClone(f.blocks.slice(0,512));for(let i=512;i<=514;i++){const header={index:i,previousHash:branch.at(-1).blockHash,timestamp:i+100};branch.push({header,blockHash:hash(header),transactions:[]});}f.s.commitGeneration(f.input(513,branch));assert.equal(f.s.pruneIndexChunks().status,'COMPLETE');assert(fs.existsSync(f.chunk(old)));f.s.commitGeneration({...f.input(514,branch),expectedActive:f.s.loadActiveGenerationSummary()});assert.equal(f.s.pruneIndexChunks().status,'COMPLETE');assert(!fs.existsSync(f.chunk(old)));assert(fs.existsSync(f.chunk(sealed)));assert.deepEqual(new Storage(f.dir).loadActiveGeneration().blocks,branch);});
for(const kind of ['missing','corrupt'])test(`gc: ${kind} retained nonactive chunk blocks all deletions`,t=>{const f=fixture(t);f.append(7);const prev=f.manifest().indexRoot.payload.chunks[0];f.append(8);if(kind==='missing')fs.unlinkSync(f.chunk(prev));else fs.writeFileSync(f.chunk(prev),'{}');const before=f.files();const r=f.s.pruneIndexChunks();assert.equal(r.status,'DEFERRED');assert.deepEqual(r.removed,[]);assert.deepEqual(f.files(),before);});
test('gc: invalid active pointer and incomplete staging prevent sweep',t=>{const f=fixture(t);f.append(7);f.append(8);const before=f.files(),p=f.pointer();fs.writeFileSync(f.s.activePointerFile,'{}');assert.equal(f.s.pruneIndexChunks().status,'DEFERRED');assert.deepEqual(f.files(),before);fs.writeFileSync(f.s.activePointerFile,p);fs.mkdirSync(path.join(f.s.generationsDirectory,'.staging-incomplete'));assert.equal(f.s.pruneIndexChunks().status,'DEFERRED');assert.deepEqual(f.files(),before);});
test('gc: uncertain commit keeps all retained manifests reachable; unrelated files untouched',t=>{const f=fixture(t);f.append(7);f.s.fault=p=>{if(p==='active-pointer-committed')throw Error('fault');};assert.throws(()=>f.append(8),{code:'GENESIS_COMMIT_UNCERTAIN'});const other=path.join(f.s.indexDirectory,'notes.txt');fs.writeFileSync(other,'keep');const before=f.files();const reopened=new Storage(f.dir,{chunkedIndex:true});assert.equal(reopened.pruneIndexChunks().status,'COMPLETE');assert.deepEqual(f.files(),before);assert.equal(reopened.loadActiveGeneration().height,8);assert.equal(fs.readFileSync(other,'utf8'),'keep');});
test('gc: flat ledger without index directory is safe and unchanged',t=>{const f=fixture(t,6,false);const before=f.pointer();assert.deepEqual(f.s.pruneIndexChunks(),{status:'COMPLETE',removed:[],referenced:0});assert.equal(f.pointer(),before);assert.equal(f.s.loadActiveGeneration().height,6);});
test('gc: retained manifest corruption and failed durability barrier prevent deletion',t=>{const f=fixture(t);f.append(7);f.append(8);const active=JSON.parse(f.pointer()).payload.generationId;const prior=f.generations().find(n=>n!==active);const file=path.join(f.s.generationsDirectory,prior,'manifest.json');const saved=fs.readFileSync(file);const before=f.files();fs.writeFileSync(file,'{}');assert.equal(f.s.pruneIndexChunks().status,'DEFERRED');assert.deepEqual(f.files(),before);fs.writeFileSync(file,saved);f.s.synchronizeActivePointer=()=>{throw Error('injected fsync failure');};assert.equal(f.s.pruneIndexChunks().status,'DEFERRED');assert.deepEqual(f.files(),before);});
