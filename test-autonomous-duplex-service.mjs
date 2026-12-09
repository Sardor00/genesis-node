
import {
  createGenesisDuplexHub
} from "./genesis-v4-duplex-service.mjs"


import {
  createRequestBudget,
  createPublicSyncGate,
  createDuplexPolicy
} from "./genesis-v4-duplex-policy.mjs"


import {
  createSecurePeerServer,
  connectSecurePeer
} from "./genesis-v4-secure-peer-transport.mjs"

import {
  createSecurePeerConnection
} from "./genesis-v4-secure-peer-rpc.mjs"

import {
  parseBlockAnnouncement,
  createBlockAnnouncementReceiver,
  sendBlockAnnouncement
} from "./genesis-v4-block-announcement.mjs"

import {
  mineAndAnnounce
} from "./genesis-v4-autonomous-mining.mjs"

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


  console.log("===== PREPARE PERMISSIONLESS ADMISSION =====")

  trustB.clear()

  assert.equal(trustB.size,0)

  assert(trustA.has(identityB.publicKeyHex))

  pass("Server has no preapproved client identities")



  const hubs=new Map()

  function createSession(socket,peer,node){

    let hub=hubs.get(node)

    if(!hub){

      hub=createGenesisDuplexHub({
        node,
        maxSessions:4,
        globalMaxRequests:64,
        peerMaxRequests:32,
        windowMs:60000,
        onError:error=>failures.push(error)
      })

      hubs.set(node,hub)
      pollers.push(hub)
    }

    const connection=hub.attach(socket,peer)

    connections.push(connection)

    return connection
  }

  let serverSession=null
  let acceptedConnections=0

  console.log("===== START PERMISSIONLESS TLS LISTENER =====")

  const server=createSecurePeerServer({
    host:"127.0.0.1",
    port:0,
    key,
    cert,
    identity:identityB,
    trustedPeers:trustB,
    admissionMode:"permissionless",
    maxConnections:4,

    onSecurePeer(socket,peer){

      acceptedConnections++

      serverSession=createSession(
        socket,peer,nodeB
      )
    }
  })

  services.push(server)

  await server.listen()

  pass("Permissionless laboratory listener started")

  console.log("===== CONNECT OUTBOUND-ONLY MINING NODE =====")

  const connected=await connectSecurePeer({
    host:"127.0.0.1",
    port:server.server.address().port,
    servername:"localhost",
    ca:cert,
    identity:identityA,
    trustedPeers:trustA
  })

  assert.equal(
    connected.peer.peerPublicKeyHex,
    identityB.publicKeyHex
  )

  const clientSession=createSession(
    connected.socket,
    connected.peer,
    nodeA
  )

  await waitFor(()=>serverSession!==null)

  assert.equal(
    serverSession.peer.peerPublicKeyHex,
    identityA.publicKeyHex
  )

  assert.equal(trustB.size,0)
  assert.equal(acceptedConnections,1)

  pass("Previously unknown client authenticated without allowlisting")
  pass("Client verified pinned server identity")
  pass("One bidirectional TLS connection established")

  console.log("===== VERIFY SESSION RESTRICTIONS =====")

  await assert.rejects(
    clientSession.request({
      method:"POST",
      path:"/v1/transactions",
      body:{}
    }),
    error=>error.status===405
  )

  pass("Unsupported transaction submission rejected")

  await assert.rejects(
    clientSession.request({
      method:"POST",
      path:"/v1/messages/BLOCK_ANNOUNCE",
      body:{}
    }),
    error=>error.status===400
  )

  pass("Malformed block announcement rejected")

  assert.equal(nodeA.getStatus().height,0)
  assert.equal(nodeB.getStatus().height,0)

  pass("Invalid requests did not modify either blockchain")

  const minerA=new GenesisOnlineMiner(nodeA)
  const minerB=new GenesisOnlineMiner(nodeB)

  miners.push(minerA,minerB)

  console.log("===== OUTBOUND NODE MINES INDEPENDENTLY =====")

  const first=await mineAndAnnounce({
    miner:minerA,
    options:{miner:addressA},
    connections:[clientSession]
  })

  assert.equal(first.status,"MINED")

  assert.equal(
    first.announcements[0].status,
    "ACKNOWLEDGED"
  )

  await waitFor(()=>
    nodeB.getStatus().height===1
  )

  assert.equal(
    nodeB.getStatus().lastBlockHash,
    first.block.blockHash
  )

  pass("Outbound-only node mined and propagated block")
  pass("Server retrieved block over existing TLS session")

  console.log("===== SERVER NODE MINES INDEPENDENTLY =====")

  const second=await mineAndAnnounce({
    miner:minerB,
    options:{miner:addressB},
    connections:[serverSession]
  })

  assert.equal(second.status,"MINED")

  assert.equal(
    second.announcements[0].status,
    "ACKNOWLEDGED"
  )

  await waitFor(()=>
    nodeA.getStatus().height===2
  )

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    second.block.blockHash
  )

  pass("Server independently mined and announced block")
  pass("Outbound node recovered block on same connection")

  const duplicate=await sendBlockAnnouncement(
    serverSession,second.block
  )

  assert.equal(
    duplicate.reason,"ALREADY_KNOWN"
  )

  pass("Known block safely deduplicated")

  assert.equal(acceptedConnections,1)
  assert.equal(services.length,1)

  pass("No reverse connection or client listener required")

  console.log("===== INDEPENDENT CONSENSUS VERIFICATION =====")

  verifyLedger(nodeA)
  verifyLedger(nodeB)

  assert.deepEqual(nodeA.state,nodeB.state)

  for(const node of [nodeA,nodeB]){

    assert.equal(
      BigInt(node.state.balances[addressA]),
      BigInt(subsidyAtHeight(1))
    )

    assert.equal(
      BigInt(node.state.balances[addressB]),
      BigInt(subsidyAtHeight(2))
    )
  }

  pass("Both ledgers and autonomous rewards independently verified")

  assert.equal(failures.length,0)


  console.log("===== VERIFY PUBLIC REQUEST LIMIT =====")

  const before=nodeB.getStatus()

  let limited=false

  for(let i=0;i<33;i++){

    try{

      await clientSession.request({
        method:"GET",
        path:"/v1/status"
      })

    }catch(error){

      assert.equal(error.status,429)
      assert.equal(
        error.body.reason,"RATE_LIMIT"
      )

      limited=true

      break
    }
  }

  assert(limited)

  pass("Excessive authenticated requests rate limited")

  await assert.rejects(
    clientSession.request({
      method:"GET",
      path:"/v1/status"
    }),
    error=>error.status===429
  )

  pass("Rate limit remains enforced")

  const after=nodeB.getStatus()

  assert.equal(after.height,before.height)

  assert.equal(
    after.lastBlockHash,before.lastBlockHash
  )

  verifyLedger(nodeB)

  pass("Request flooding did not modify blockchain")

  assert(!hubs.get(nodeA).getStatus().synchronizing)
  assert(!hubs.get(nodeB).getStatus().synchronizing)

  pass("Both shared synchronization gates released")



  console.log("===== SESSION LIFECYCLE VERIFICATION =====")

  assert.equal(
    hubs.get(nodeA).getStatus().sessions,1
  )

  assert.equal(
    hubs.get(nodeB).getStatus().sessions,1
  )

  pass("Each node owns exactly one duplex session")

  await clientSession.close()

  await waitFor(()=>
    hubs.get(nodeA).getStatus().sessions===0 &&
    hubs.get(nodeB).getStatus().sessions===0
  )

  pass("Disconnected sessions automatically removed")

  for(const hub of hubs.values()){

    const first=hub.close()
    const second=hub.close()

    assert.equal(first,second)

    await first

    const status=hub.getStatus()

    assert.equal(status.sessions,0)
    assert.equal(status.synchronizing,false)
    assert.equal(status.closing,true)
  }

  pass("Hub shutdown is idempotent")
  pass("No active sessions or synchronization remain")

  assert.equal(failures.length,0)

  console.log("===== FINAL DUPLEX NETWORK =====")


  console.log("Node A height:",nodeA.getStatus().height)
  console.log("Node B height:",nodeB.getStatus().height)
  console.log("Shared tip:",second.block.blockHash)
  console.log("TLS connections:",acceptedConnections)
  console.log("Server trusted client identities:",trustB.size)
  console.log("Client incoming listener: NO")
  console.log("Central mining gateway: NO")
  console.log("TOTAL CHECKS PASSED:",checks)
  console.log("RESULT: REUSABLE DUPLEX SERVICE PASSED")

}finally{

  for(const poller of pollers)await poller.close()
  for(const miner of miners)await miner.close()
  for(const connection of connections)connection.close()
  for(const service of services)await service.close()
  for(const node of nodes)await node.close()

  fs.rmSync(root,{recursive:true,force:true})
}
