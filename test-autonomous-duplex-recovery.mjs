
import {
  createSecurePeerServer,
  connectSecurePeer
} from "./genesis-v4-secure-peer-transport.mjs"

import {
  createGenesisDuplexHub
} from "./genesis-v4-duplex-service.mjs"

import {
  createDuplexSupervisor
} from "./genesis-v4-duplex-supervisor.mjs"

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


  trustB.clear()

  const hubA=createGenesisDuplexHub({
    node:nodeA,
    onError:error=>failures.push(error)
  })

  const hubB=createGenesisDuplexHub({
    node:nodeB,
    onError:error=>failures.push(error)
  })

  pollers.push(hubA,hubB)

  const minerA=new GenesisOnlineMiner(nodeA)
  const minerB=new GenesisOnlineMiner(nodeB)

  miners.push(minerA,minerB)

  console.log("===== PREPARE LONGER BLOCKCHAIN =====")

  for(let height=1;height<=18;height++){

    const result=await minerB.mine({
      miner:addressB
    })

    assert.equal(result.status,"MINED")
    assert.equal(result.block.header.index,height)
  }

  assert.equal(nodeA.getStatus().height,0)
  assert.equal(nodeB.getStatus().height,18)

  verifyLedger(nodeB)

  pass("Independent 18-block blockchain prepared")

  let port=0

  async function startServer(){

    const server=createSecurePeerServer({
      host:"127.0.0.1",
      port,
      key,cert,
      identity:identityB,
      trustedPeers:trustB,
      admissionMode:"permissionless",
      maxConnections:4,
      maxConnectionsPerIp:2,

      onSecurePeer(socket,peer){

        try{

          hubB.attach(socket,peer)

        }catch{

          socket.destroy()
        }
      }
    })

    services.push(server)

    await server.listen()

    port=server.server.address().port

    return server
  }

  let server=await startServer()

  const reconnectErrors=[]

  const supervisor=createDuplexSupervisor({
    node:nodeA,
    intervalMs:500,
    maxBackoffMs:2000,

    async connect(){

      const connected=await connectSecurePeer({
        host:"127.0.0.1",
        port,
        servername:"localhost",
        ca:cert,
        identity:identityA,
        trustedPeers:trustA
      })

      return hubA.attach(
        connected.socket,
        connected.peer
      )
    },

    onError:error=>reconnectErrors.push(error)
  })

  pollers.unshift(supervisor)

  console.log("===== BOUNDED BLOCKCHAIN CATCH-UP =====")

  const round1=supervisor.runRound()

  assert.equal(
    round1,supervisor.runRound()
  )

  pass("Concurrent catch-up rounds deduplicated")

  const first=await round1

  assert.equal(first.ok,true)
  assert.equal(first.result.partial,true)
  assert.equal(nodeA.getStatus().height,16)

  pass("First round respected 16-block download limit")

  const second=await supervisor.runRound()

  assert.equal(second.ok,true)
  assert.equal(nodeA.getStatus().height,18)

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    nodeB.getStatus().lastBlockHash
  )

  pass("Second round completed blockchain catch-up")

  assert.equal(
    supervisor.getStatus().connections,1
  )

  pass("Both rounds reused one TLS session")

  console.log("===== SIMULATE NETWORK OUTAGE =====")

  await server.close()

  services.splice(services.indexOf(server),1)

  await waitFor(()=>
    hubA.getStatus().sessions===0 &&
    hubB.getStatus().sessions===0
  )

  pass("Disconnected sessions released")

  const offline=await minerA.mine({
    miner:addressA
  })

  assert.equal(offline.status,"MINED")
  assert.equal(offline.block.header.index,19)

  pass("Outbound node independently mined while offline")

  const failed=await supervisor.runRound()

  assert.equal(failed.ok,false)

  assert.equal(nodeA.getStatus().height,19)
  assert.equal(nodeB.getStatus().height,18)

  pass("Failed reconnection preserved committed blockchain")

  console.log("===== RESTORE NETWORK CONNECTION =====")

  server=await startServer()

  assert(supervisor.start())
  assert.equal(supervisor.start(),false)

  await waitFor(()=>
    nodeB.getStatus().height===19 &&
    supervisor.getStatus().successfulRounds>=3
  )

  assert(
    supervisor.getStatus().connections>=2
  )

  assert.equal(
    nodeB.getStatus().lastBlockHash,
    offline.block.blockHash
  )

  pass("Supervisor automatically reconnected")
  pass("Offline-mined block propagated after reconnection")

  console.log("===== VERIFY RECOVERED NETWORK =====")

  verifyLedger(nodeA)
  verifyLedger(nodeB)

  assert.deepEqual(nodeA.state,nodeB.state)

  pass("Both independent blockchains verified")

  assert.equal(failures.length,0)
  assert(reconnectErrors.length>=1)

  await supervisor.close()
  await hubA.close()
  await hubB.close()

  assert.equal(hubA.getStatus().sessions,0)
  assert.equal(hubB.getStatus().sessions,0)

  assert(!hubA.getStatus().synchronizing)
  assert(!hubB.getStatus().synchronizing)

  pass("Recovery supervisor and sessions cleanly stopped")

  console.log("===== FINAL RECOVERED NETWORK =====")
  console.log("Node A height:",nodeA.getStatus().height)
  console.log("Node B height:",nodeB.getStatus().height)
  console.log("Shared tip:",offline.block.blockHash)
  console.log("Client incoming listener: NO")
  console.log("Central gateway used: NO")
  console.log("TOTAL CHECKS PASSED:",checks)
  console.log("RESULT: DUPLEX NETWORK RECOVERY PASSED")

}finally{

  for(const poller of pollers)await poller.close()
  for(const miner of miners)await miner.close()
  for(const connection of connections)connection.close()
  for(const service of services)await service.close()
  for(const node of nodes)await node.close()

  fs.rmSync(root,{recursive:true,force:true})
}
