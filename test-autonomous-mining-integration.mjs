
import {
  mineAndAnnounce
} from "./genesis-v4-autonomous-mining.mjs"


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

  await assert.rejects(
    connectionAB.request({
      method:"POST",
      path:"/v1/messages/BLOCK_ANNOUNCE",
      body:{}
    }),
    error=>error.status===400
  )

  pass("Malformed block announcement rejected")

  assert.equal(nodeB.getStatus().height,0)


  console.log("===== NODE A MINES INDEPENDENTLY =====")

  const resultA=await mineAndAnnounce({
    miner:minerA,
    options:{miner:addressA},
    connections:[connectionAB]
  })

  assert.equal(resultA.status,"MINED")
  assert.equal(resultA.block.header.index,1)


  pass("Node A constructed and mined its own block")

  assert.equal(
    resultA.announcements.length,1
  )

  assert.equal(
    resultA.announcements[0].status,
    "ACKNOWLEDGED"
  )

  pass("Committed block automatically announced")

  await waitFor(()=>
    nodeB.getStatus().height===1
  )

  assert.equal(
    nodeB.getStatus().lastBlockHash,
    resultA.block.blockHash
  )


  pass("Node B synchronized announced block without polling")

  const duplicate=await sendBlockAnnouncement(
    connectionAB,resultA.block
  )

  assert.equal(
    duplicate.reason,"ALREADY_KNOWN"
  )

  pass("Known block announcement safely deduplicated")


  console.log("===== NODE B MINES INDEPENDENTLY =====")

  const resultB=await mineAndAnnounce({
    miner:minerB,
    options:{miner:addressB},
    connections:[connectionBA]
  })

  assert.equal(resultB.status,"MINED")
  assert.equal(resultB.block.header.index,2)

  assert.equal(
    resultB.block.header.previousHash,
    resultA.block.blockHash
  )


  pass("Node B independently extended Node A blockchain")

  assert.equal(
    resultB.announcements.length,1
  )

  assert.equal(
    resultB.announcements[0].status,
    "ACKNOWLEDGED"
  )

  pass("Committed block automatically announced")

  await waitFor(()=>
    nodeA.getStatus().height===2
  )

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    resultB.block.blockHash
  )

  pass("Node A automatically synchronized Node B block")

  console.log("===== VERIFY CONSENSUS AND REWARDS =====")

  verifyLedger(nodeA)
  verifyLedger(nodeB)

  assert.deepEqual(nodeA.state,nodeB.state)

  pass("Both ledgers independently verified")

  const rewardA=BigInt(subsidyAtHeight(1))
  const rewardB=BigInt(subsidyAtHeight(2))

  assert.equal(
    BigInt(nodeA.state.balances[addressA]),
    rewardA
  )

  assert.equal(
    BigInt(nodeB.state.balances[addressB]),
    rewardB
  )

  pass("Both autonomous mining rewards verified")

  const expectedTip=resultB.block.blockHash

  console.log("===== RESTART INDEPENDENT NODES =====")

  for(const poller of pollers)await poller.close()

  for(const miner of miners)await miner.close()

  for(const connection of connections)connection.close()

  for(const service of services)await service.close()

  pollers.length=0
  miners.length=0
  connections.length=0
  services.length=0

  for(const node of nodes)await node.close()

  nodes.clear()

  nodeA=openNode(directoryA)
  nodeB=openNode(directoryB)

  for(const node of [nodeA,nodeB]){

    assert.equal(node.getStatus().height,2)

    assert.equal(
      node.getStatus().lastBlockHash,
      expectedTip
    )

    verifyLedger(node)
  }

  pass("Both independent ledgers survived restart")

  assert.equal(failures.length,0)

  console.log("===== FINAL AUTONOMOUS NETWORK =====")
  console.log("Node A height:",nodeA.getStatus().height)
  console.log("Node B height:",nodeB.getStatus().height)
  console.log("Shared tip:",expectedTip)
  console.log("Node A reward units:",rewardA.toString())
  console.log("Node B reward units:",rewardB.toString())
  console.log("Gateway used: NO")
  console.log("TOTAL CHECKS PASSED:",checks)
  console.log("RESULT: AUTOMATIC MINING PROPAGATION PASSED")

}finally{

  for(const poller of pollers)await poller.close()
  for(const miner of miners)await miner.close()
  for(const connection of connections)connection.close()
  for(const service of services)await service.close()
  for(const node of nodes)await node.close()

  fs.rmSync(root,{recursive:true,force:true})
}
