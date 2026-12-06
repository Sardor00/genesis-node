import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {createPeerIdentity} from './genesis-v4-peer-auth.mjs';
import {connectSecurePeer} from './genesis-v4-secure-peer-transport.mjs';
import {createSecurePeerConnection} from './genesis-v4-secure-peer-rpc.mjs';
import {verifyPeerAdvertisement} from './genesis-v4-peer-advertisement.mjs';
import {GenesisNode} from './genesis-v4-node.mjs';
import {GenesisGenerationStorage} from './genesis-v4-generation-storage.mjs';
import {inspectIndependentLedger} from './genesis-v4-independent-ledger.mjs';
import {synchronizeBatch} from './genesis-v4-incremental-sync.mjs';
import {runSyncLoop} from './sync-loop.mjs';

if(process.argv[2]==='--check') {
  console.log('PASS: Client dependencies loaded');
  process.exit(0);
}
const [bootstrap,state,...flags]=process.argv.slice(2);
assert.ok(bootstrap && state && (flags.length===0 || (flags.length===1 && flags[0]==='--once')), 'Usage: node live-internet-sync.mjs BOOTSTRAP STATE [--once]');
const once=flags.includes('--once');
const record=JSON.parse(fs.readFileSync(bootstrap,'utf8'));
// This bundled historical advertisement is a pinned bootstrap record, not a live discovery advertisement.
const peer=verifyPeerAdvertisement(record,{networkMode:'public',now:record.payload.issuedAt}).payload.descriptor;
assert.equal(peer.peerId,'c9b0a630253e32100bf27682fe4ff4c2abb190f831e6fd6ab274030b46b4c530');
assert.equal(peer.host,'45.135.180.159');
const certificate=new crypto.X509Certificate(peer.certificatePem);
assert.ok(Date.parse(certificate.validFrom)<=Date.now() && Date.parse(certificate.validTo)>Date.now(),'Bootstrap TLS certificate outside validity period; obtain a trusted updated release');
assert.equal(fs.realpathSync(state),state);
assert.equal(fs.statSync(state).mode&0o777,0o700,'State directory must be private (0700)');
const genesisFile=path.join(state,'genesis.json');
assert.ok(fs.lstatSync(genesisFile).isFile(),'Genesis must be a regular file');
const genesis=JSON.parse(fs.readFileSync(genesisFile,'utf8'));
assert.deepEqual(genesis,JSON.parse(fs.readFileSync('genesis-v4-testnet-genesis.json','utf8')));
const directory=path.join(state,'ledger');
assert.equal(fs.realpathSync(directory),directory);
assert.equal(fs.statSync(directory).mode&0o777,0o700,'Ledger directory must be private (0700)');
const node=new GenesisNode({directory,genesisFile,genesisValidator:path.resolve('genesis-v4-validate.mjs'),generationMode:true});
const controller=new AbortController();
const signal=controller.signal;
let active=null;
const stop=()=>{controller.abort();active?.close();};
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
const identity=createPeerIdentity(); // Ephemeral client identity, reused across reconnects in this process.
let initialized=false;
try {
  node.initialize();
  initialized=true;
  const storage=new GenesisGenerationStorage(directory);
  console.log('LOCAL BLOCK HEIGHT:',inspectIndependentLedger(storage).height);
  await runSyncLoop({signal,once,
    async connect(){
      const session=await connectSecurePeer({host:peer.host,port:44002,servername:peer.host,ca:peer.certificatePem,expectedRemoteAddress:peer.host,expectedCertificatePem:peer.certificatePem,identity,trustedPeers:new Set([peer.publicKeyHex]),handshakeTimeoutMs:15000});
      session.socket.on('error',()=>{});
      let rpc;
      try {
        assert.equal(session.peer.peerId,peer.peerId);
        rpc=createSecurePeerConnection(session.socket,{peerIdentity:session.peer,maxFrameBytes:192*1024,onRequest:async()=>({status:405,body:{}})});
        let closed=false;
        active={
          rpc:{async request(options){
            await sleep(700,undefined,{signal});
            const response=await rpc.request(options);
            if(response.status===429 || response.status===503){
              const error=new Error('Server temporarily unavailable: '+response.status);
              error.code='GENESIS_TEMPORARY_RPC';
              throw error;
            }
            return response;
          }},
          close(){if(closed)return;closed=true;rpc.close();session.socket.destroy();active=null;}
        };
        console.log('PASS: DIRECT INTERNET CONNECTION AUTHENTICATED');
        return active;
      }catch(error){rpc?.close();session.socket.destroy();throw error;}
    },
    async syncBatch(session){
      assert.ok(!node.recoveryRequired && !node.pendingOrphanRecovery,'Local ledger requires recovery');
      return synchronizeBatch({rpc:session.rpc,node,storage,genesis,maxBlocks:16,maxDurationMs:60000});
    },
    report(event,result){
      if(event==='retry')console.log('RECONNECT:',result.message,`retry in ${result.delayMs/1000}s`);
      else console.log('SYNC:',result.height,'status='+result.status,'supplyUnits='+result.totalSupplyUnits);
    }
  });
  console.log('FINAL VERIFIED LEDGER:',JSON.stringify(inspectIndependentLedger(storage),null,2));
  console.log('GENESIS NODE STOPPED CLEANLY');
} catch(error) {
  console.error('GENESIS STOPPED:',error.code??'',error.message);
  process.exitCode=1;
} finally {
  active?.close();
  process.removeListener('SIGINT',stop);
  process.removeListener('SIGTERM',stop);
  if(initialized) node.close();
}
