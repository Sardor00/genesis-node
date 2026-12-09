
import {
  GenesisSecurePeerManager
} from "./genesis-v4-secure-peer-manager.mjs"

import {
  GenesisMultiPeerSync
} from "./genesis-v4-multipeer-sync.mjs"


import {
  createBlockAnnouncementReceiver,
  sendBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import {execFileSync} from "node:child_process"

import {
  GenesisNode
} from "./genesis-v4-node.mjs"

import {
  GenesisOnlineMiner
} from "./genesis-v4-online-miner.mjs"

import {
  createPeerIdentity
} from "./genesis-v4-peer-auth.mjs"

import {
  createGenesisSecurePeerService,
  connectGenesisSecurePeer,
  syncFromSecurePeer
} from "./genesis-v4-secure-peer-service.mjs"

import {
  verifyIndependentChain
} from "./genesis-v4-independent-verifier.mjs"

import {
  deriveV4AddressFromPublicKey
} from "./wallet/engine/genesis-v4-wallet-transaction.mjs"

import {
  subsidyAtHeight
} from "./genesis-v4-state.mjs"

const root=fs.mkdtempSync(
  path.join(os.tmpdir(),"genesis-autonomous-")
)

const genesisFile=path.resolve(
  "genesis-v4-testnet-genesis.json"
)

const genesisValidator=path.resolve(
  "genesis-v4-validate.mjs"
)

const directoryA=path.join(root,"node-a")
const directoryB=path.join(root,"node-b")

const nodes=new Set()
const miners=[]
const services=[]
const connections=[]
const pollers=[]
const failures=[]

let checks=0

function pass(message){
  checks++
  console.log("PASS: "+message)
}

function newAddress(){

  const pair=crypto.generateKeyPairSync("ed25519")

  const publicKey=pair.publicKey.export({
    format:"der",
    type:"spki"
  }).subarray(-32).toString("hex").toUpperCase()

  return deriveV4AddressFromPublicKey(publicKey)
}

function openNode(directory){

  const node=new GenesisNode({
    directory,
    genesisFile,
    genesisValidator,
    generationMode:true,
    maxReorgDepth:10,
    mempoolOptions:{
      storagePath:path.join(directory,"mempool.json")
    }
  })

  nodes.add(node)

  node.initialize()

  return node
}

function verifyLedger(node){

  const result=verifyIndependentChain(
    node.chainHistory
  )

  const status=node.getStatus()

  assert.equal(
    result.tipHash,
    status.lastBlockHash
  )

  assert.equal(
    String(result.cumulativeWork),
    String(status.cumulativeWork)
  )

  assert.deepEqual(result.state,node.state)
}

function startPolling(node,connection){

  let active=null
  let closed=false

  const timer=setInterval(()=>{

    if(closed || active || failures.length)return

    active=(async()=>{

      const remote=await connection.request({
        method:"GET",
        path:"/v1/status"
      })

      assert.equal(
        remote.chainId,
        "GENESIS-V4-TESTNET-1"
      )

      if(remote.height>node.getStatus().height){

        const result=await syncFromSecurePeer(
          node,connection,{
            maxBlocksPerSync:16,
            maxSyncDurationMs:15000
          }
        )

        assert(!result.deferred)

        console.log(
          "AUTO SYNC: height="+node.getStatus().height
        )
      }

    })().catch(error=>{

      failures.push(error)

    }).finally(()=>{

      active=null

    })

  },500)

  const poller={
    async close(){
      closed=true
      clearInterval(timer)
      await active
    }
  }

  pollers.push(poller)
}

async function waitFor(predicate){

  const deadline=Date.now()+20000

  while(!predicate()){

    if(failures.length)throw failures[0]

    assert(
      Date.now()<deadline,
      "Automatic block synchronization timed out"
    )

    await new Promise(resolve=>setTimeout(resolve,50))
  }

  if(failures.length)throw failures[0]
}

try{

  console.log("===== INITIALIZE INDEPENDENT NODES =====")

  let nodeA=openNode(directoryA)
  let nodeB=openNode(directoryB)

  assert.equal(nodeA.getStatus().height,0)
  assert.equal(nodeB.getStatus().height,0)

  assert.notEqual(directoryA,directoryB)

  pass("Two independent persistent ledgers initialized")

  const addressA=newAddress()
  const addressB=newAddress()

  assert.notEqual(addressA,addressB)

  pass("Independent test reward addresses generated")

  console.log("===== CREATE SECURE PEER NETWORK =====")

  const keyFile=path.join(root,"key.pem")
  const certFile=path.join(root,"cert.pem")

  execFileSync("openssl",[
    "req","-x509","-newkey","rsa:2048",
    "-nodes",
    "-keyout",keyFile,
    "-out",certFile,
    "-days","1",
    "-subj","/CN=localhost",
    "-addext","subjectAltName=DNS:localhost,IP:127.0.0.1"
  ],{stdio:"ignore"})

  const key=fs.readFileSync(keyFile)
  const cert=fs.readFileSync(certFile)

  const identityA=createPeerIdentity()
  const identityB=createPeerIdentity()

  assert.match(identityA.publicKeyHex,/^[A-F0-9]{64}$/)
  assert.match(identityB.publicKeyHex,/^[A-F0-9]{64}$/)

  assert.notEqual(
    identityA.publicKeyHex,
    identityB.publicKeyHex
  )

  const trustA=new Set([identityB.publicKeyHex])
  const trustB=new Set([identityA.publicKeyHex])

  let receiverA
  let receiverB

  const serviceA=createGenesisSecurePeerService(
    nodeA,{
      host:"127.0.0.1",
      port:0,
      key,cert,
      identity:identityA,
      trustedPeers:trustA,
      onBlockAnnouncement:notice=>
        receiverA?.notify(notice) ??
        {reason:"UNAVAILABLE"}
    }
  )

  services.push(serviceA)

  const serviceB=createGenesisSecurePeerService(
    nodeB,{
      host:"127.0.0.1",
      port:0,
      key,cert,
      identity:identityB,
      trustedPeers:trustB,
      onBlockAnnouncement:notice=>
        receiverB?.notify(notice) ??
        {reason:"UNAVAILABLE"}
    }
  )

  services.push(serviceB)

  await serviceA.listen()
  await serviceB.listen()

  const connectionAB=await connectGenesisSecurePeer({
    host:"127.0.0.1",
    port:serviceB.address().port,
    servername:"localhost",
    ca:cert,
    publicKeyHex:identityB.publicKeyHex
  },{
    identity:identityA,
    trustedPeers:trustA
  })

  connections.push(connectionAB)

  const connectionBA=await connectGenesisSecurePeer({
    host:"127.0.0.1",
    port:serviceA.address().port,
    servername:"localhost",
    ca:cert,
    publicKeyHex:identityA.publicKeyHex
  },{
    identity:identityB,
    trustedPeers:trustB
  })

  connections.push(connectionBA)

  pass("Two authenticated TLS peer connections established")

  const minerA=new GenesisOnlineMiner(nodeA)
  const minerB=new GenesisOnlineMiner(nodeB)

  miners.push(minerA,minerB)


  receiverA=createBlockAnnouncementReceiver({
    node:nodeA,

    resolveConnection:key=>
      key===identityB.publicKeyHex
        ?connectionAB:null,

    synchronize:connection=>
      syncFromSecurePeer(nodeA,connection,{
        maxBlocksPerSync:16,
        maxSyncDurationMs:15000
      }),

    onError:error=>failures.push(error)
  })

  receiverB=createBlockAnnouncementReceiver({
    node:nodeB,

    resolveConnection:key=>
      key===identityA.publicKeyHex
        ?connectionBA:null,

    synchronize:connection=>
      syncFromSecurePeer(nodeB,connection,{
        maxBlocksPerSync:16,
        maxSyncDurationMs:15000
      }),

    onError:error=>failures.push(error)
  })

  pollers.push(receiverA,receiverB)




  pass("Event-driven block receivers started")

  const endpointB={
    host:"127.0.0.1",
    port:serviceB.address().port,
    servername:"localhost",
    ca:cert,
    publicKeyHex:identityB.publicKeyHex
  }

  const endpointA={
    host:"127.0.0.1",
    port:serviceA.address().port,
    servername:"localhost",
    ca:cert,
    publicKeyHex:identityA.publicKeyHex
  }

  const relayErrors=[]

  const manager=new GenesisSecurePeerManager({
    node:nodeA,
    identity:identityA,
    trustedPeers:trustA,
    peers:[endpointB],

    retry:{
      maxQueue:64,
      maxRetries:5,
      baseDelayMs:100,
      maxDelayMs:400,
      jitterRatio:0,
      concurrency:1
    },

    onError:item=>relayErrors.push(item)
  })

  pollers.push(manager)

  function drained(){

    const status=manager.getRetryStatus()

    return status.queued===0 &&
      status.running===0
  }

  console.log("===== SIMULATE TEMPORARY PEER FAILURE =====")

  const originalReceiver=receiverB

  let requests=0

  receiverB={
    notify(notice){

      requests++

      if(requests===1){

        return {reason:"BUSY"}
      }

      return originalReceiver.notify(notice)
    }
  }

  const first=await minerA.mine({
    miner:addressA
  })

  assert.equal(first.status,"MINED")

  const queued=manager.announceBlock(first.block)

  assert.equal(queued.queuedCount,1)

  const duplicate=
    manager.announceBlock(first.block)

  assert.equal(duplicate.queuedCount,0)

  pass("Duplicate announcement retry job rejected")

  await waitFor(()=>requests>=2)

  assert(
    relayErrors.some(item=>item.retrying===true)
  )

  pass("Temporary peer rejection automatically retried")

  await waitFor(()=>
    nodeB.getStatus().height===1 && drained()
  )

  assert.equal(
    nodeB.getStatus().lastBlockHash,
    first.block.blockHash
  )

  pass("Retried announcement synchronized valid block")
  pass("Retry queue drained after successful delivery")

  console.log("===== VERIFY AUTOMATIC RECONNECTION =====")

  const previousConnection=
    manager.connections.get(identityB.publicKeyHex)

  assert(previousConnection)

  previousConnection.close()

  assert(previousConnection.closed())

  pass("Existing peer connection deliberately closed")

  const second=await minerA.mine({
    miner:addressA
  })

  assert.equal(second.status,"MINED")

  assert.equal(
    manager.announceBlock(second.block).queuedCount,
    1
  )

  await waitFor(()=>
    nodeB.getStatus().height===2 && drained()
  )

  const newConnection=
    manager.connections.get(identityB.publicKeyHex)

  assert(newConnection)
  assert(!newConnection.closed())

  assert.notEqual(
    newConnection,
    previousConnection
  )

  pass("New authenticated connection automatically established")

  assert.equal(
    nodeB.getStatus().lastBlockHash,
    second.block.blockHash
  )

  pass("Block propagated after peer reconnection")

  console.log("===== REJECT INACTIVE BLOCK ANNOUNCEMENT =====")

  const fake={
    header:{index:2},
    blockHash:"f".repeat(64)
  }

  const rejected=manager.announceBlock(fake)

  assert.equal(rejected.queuedCount,0)
  assert.equal(rejected.reason,"NOT_ACTIVE")

  pass("Non-active block not added to relay queue")

  console.log("===== SIMULATE LOST BLOCK ANNOUNCEMENT =====")

  const third=await minerA.mine({
    miner:addressA
  })

  assert.equal(third.status,"MINED")

  assert.equal(nodeA.getStatus().height,3)
  assert.equal(nodeB.getStatus().height,2)

  pass("New block committed without sending announcement")

  const coordinator=new GenesisMultiPeerSync({
    peers:[endpointA],

    connect:endpoint=>
      connectGenesisSecurePeer(endpoint,{
        identity:identityB,
        trustedPeers:trustB
      }),

    synchronize:(connection,peer,limits)=>
      syncFromSecurePeer(
        nodeB,connection,limits
      ),

    maxPeersPerRound:1
  })

  pollers.push(coordinator)

  const results=await coordinator.runRound()

  assert.equal(results.length,1)
  assert.equal(results[0].ok,true)

  assert.equal(nodeB.getStatus().height,3)

  assert.equal(
    nodeB.getStatus().lastBlockHash,
    third.block.blockHash
  )

  pass("Existing fallback synchronization recovered missing block")

  const idle=await coordinator.runRound()

  assert.equal(idle[0].ok,true)

  assert.equal(
    idle[0].result.receivedBlockCount,
    0
  )

  pass("Idle synchronization downloaded no duplicate blocks")

  console.log("===== VERIFY FINAL NETWORK CONSENSUS =====")

  verifyLedger(nodeA)
  verifyLedger(nodeB)

  assert.deepEqual(nodeA.state,nodeB.state)

  pass("Both independent blockchains fully verified")

  const expectedReward=
    BigInt(subsidyAtHeight(1))+
    BigInt(subsidyAtHeight(2))+
    BigInt(subsidyAtHeight(3))

  for(const node of [nodeA,nodeB]){

    assert.equal(
      BigInt(node.state.balances[addressA]),
      expectedReward
    )
  }

  pass("All mining rewards independently verified")

  assert.equal(failures.length,0)

  for(const poller of pollers){
    await poller.close()
  }

  pollers.length=0

  pass("Relay and synchronization operations cleanly drained")

  console.log("===== FINAL RESILIENT NETWORK =====")

  console.log("Node A height:",nodeA.getStatus().height)
  console.log("Node B height:",nodeB.getStatus().height)
  console.log("Shared tip:",third.block.blockHash)
  console.log("Reward units:",expectedReward.toString())
  console.log("Gateway used: NO")
  console.log("TOTAL CHECKS PASSED:",checks)
  console.log("RESULT: BLOCK RELAY RESILIENCE PASSED")

}finally{

  for(const poller of pollers)await poller.close()
  for(const miner of miners)await miner.close()
  for(const connection of connections)connection.close()
  for(const service of services)await service.close()
  for(const node of nodes)await node.close()

  fs.rmSync(root,{recursive:true,force:true})
}
