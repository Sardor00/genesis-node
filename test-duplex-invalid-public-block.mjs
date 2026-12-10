
import {
  createSecurePeerServer,
  connectSecurePeer
} from "./genesis-v4-secure-peer-transport.mjs"

import {
  createSecurePeerConnection
} from "./genesis-v4-secure-peer-rpc.mjs"

import {
  createGenesisDuplexHub
} from "./genesis-v4-duplex-service.mjs"

import {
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


  console.log("===== PREPARE PUBLIC SECURITY LAB =====")

  trustA.clear()

  const securityErrors=[]

  const hub=createGenesisDuplexHub({
    node:nodeA,
    onError:error=>securityErrors.push(error)
  })

  pollers.push(hub)

  const initialState=structuredClone(nodeA.state)
  const initialTip=nodeA.getStatus().lastBlockHash

  const miner=new GenesisOnlineMiner(nodeB)

  miners.push(miner)

  const mined=await miner.mine({
    miner:addressB
  })

  assert.equal(mined.status,"MINED")

  pass("Valid reference block independently mined")

  const server=createSecurePeerServer({
    host:"127.0.0.1",
    port:0,
    key,cert,
    identity:identityA,
    trustedPeers:trustA,
    admissionMode:"permissionless",
    maxConnections:4,
    maxConnectionsPerIp:2,

    onSecurePeer(socket,peer){

      try{
        hub.attach(socket,peer)
      }catch(error){
        failures.push(error)
        socket.destroy()
      }
    }
  })

  services.push(server)

  await server.listen()

  const remote=await connectSecurePeer({
    host:"127.0.0.1",
    port:server.server.address().port,
    servername:"localhost",
    ca:cert,
    identity:identityB,
    trustedPeers:trustB
  })

  let corrupt=true
  let blockRequests=0

  const rpc=createSecurePeerConnection(
    remote.socket,{
      peerIdentity:remote.peer,

      onRequest:async({method,path})=>{

        if(method==="GET" &&
           path==="/v1/status"){

          return {
            status:200,
            body:nodeB.getStatus()
          }
        }

        if(method==="GET" &&
           path.startsWith("/v1/block-hash/")){

          const height=Number(
            path.split("/").at(-1)
          )

          const block=nodeB.chainHistory[height]

          if(block){

            return {
              status:200,
              body:{
                height,
                blockHash:block.blockHash
              }
            }
          }
        }

        if(method==="GET" &&
           path.startsWith("/v1/blocks/")){

          const height=Number(
            path.split("/").at(-1)
          )

          const original=nodeB.chainHistory[height]

          if(original){

            const block=structuredClone(original)

            if(height===1){

              blockRequests++

              if(corrupt){

                block.blockHash="f".repeat(64)
              }
            }

            return {
              status:200,
              body:block
            }
          }
        }

        return {
          status:404,
          body:{error:"Not found"}
        }
      }
    }
  )

  const connection={

    close:()=>rpc.close(),

    async request(args){

      const result=await rpc.request(args)

      if(result.status<200 ||
         result.status>=300){

        const error=new Error("RPC rejected")

        error.status=result.status

        throw error
      }

      return result.body
    }
  }

  connections.push(connection)

  await waitFor(()=>
    hub.getStatus().sessions===1
  )

  assert.equal(trustA.size,0)

  pass("Previously unknown public peer authenticated")

  console.log("===== INVALID BLOCK REJECTION =====")

  const notice=await sendBlockAnnouncement(
    connection,mined.block
  )

  assert.equal(notice.reason,"QUEUED")

  await waitFor(()=>
    blockRequests>=1 &&
    !hub.getStatus().synchronizing
  )

  assert.equal(nodeA.getStatus().height,0)

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    initialTip
  )

  assert.deepEqual(nodeA.state,initialState)

  pass("Invalid public block did not advance blockchain")
  pass("Invalid block did not modify monetary state")
  pass("Synchronization gate released after rejection")

  console.log("===== RECOVER WITH VALID BLOCK =====")

  corrupt=false

  await sendBlockAnnouncement(
    connection,mined.block
  )

  await waitFor(()=>
    nodeA.getStatus().height===1 &&
    !hub.getStatus().synchronizing
  )

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    mined.block.blockHash
  )

  verifyLedger(nodeA)
  verifyLedger(nodeB)

  assert.deepEqual(nodeA.state,nodeB.state)

  pass("Valid block accepted after invalid block rejection")
  pass("Both monetary states independently verified")

  assert.equal(failures.length,0)

  await hub.close()

  assert.equal(hub.getStatus().sessions,0)

  pass("Public security session cleanly released")

  console.log("Rejected sync errors:",securityErrors.length)
  console.log("TOTAL CHECKS PASSED:",checks)
  console.log("RESULT: PUBLIC INVALID BLOCK REJECTION PASSED")

}finally{

  for(const poller of pollers)await poller.close()
  for(const miner of miners)await miner.close()
  for(const connection of connections)connection.close()
  for(const service of services)await service.close()
  for(const node of nodes)await node.close()

  fs.rmSync(root,{recursive:true,force:true})
}
