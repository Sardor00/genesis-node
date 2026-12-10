import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import net from "node:net"

import {
  spawn,
  execFileSync
} from "node:child_process"

import {
  setTimeout as sleep
} from "node:timers/promises"

import {
  loadOrCreatePeerIdentity
} from "./genesis-v4-peer-identity.mjs"

import {
  saveTrustedPeers
} from "./genesis-v4-peer-registry.mjs"

import {
  connectGenesisSecurePeer
} from "./genesis-v4-secure-peer-service.mjs"

const root=fs.mkdtempSync(
  path.join(os.tmpdir(),"genesis-three-duplex-")
)

const children=[]
const observers=[]
const usedPorts=new Set()

const keyFile=path.join(root,"tls.key")
const certFile=path.join(root,"tls.crt")

const reward=
  "TGEN4FB036424C37856321DAB9E8992B2B0061B5433BC627CAE48"

async function freePort(){

  while(true){

    const port=await new Promise((resolve,reject)=>{

      const server=net.createServer()

      server.once("error",reject)

      server.listen(0,"127.0.0.1",()=>{

        const port=server.address().port

        server.close(()=>resolve(port))
      })
    })

    if(!usedPorts.has(port)){

      usedPorts.add(port)

      return port
    }
  }
}

async function waitFor(check,label){

  const deadline=Date.now()+15000

  while(Date.now()<deadline){

    for(const record of children){

      assert(!record.exited,
        "Node stopped: "+record.name)
    }

    const result=await check()

    if(result)return result

    await sleep(200)
  }

  throw new Error("Timeout: "+label)
}

function launch(name,directory,port,options={}){

  const env={...process.env}

  for(const name of Object.keys(env)){

    if(name.startsWith("GENESIS_")){

      delete env[name]
    }
  }

  Object.assign(env,{
    GENESIS_PEER_DATA_DIR:directory,
    GENESIS_PEER_HOST:"127.0.0.1",
    GENESIS_PEER_PORT:String(port),
    GENESIS_TLS_KEY_FILE:keyFile,
    GENESIS_TLS_CERT_FILE:certFile,
    GENESIS_SECURE_PEER_ENDPOINTS:"[]",
    GENESIS_SECURE_SYNC_PEERS:"[]",
    GENESIS_MINING_ADDRESS:reward,
    GENESIS_SYNC_INTERVAL_MS:"60000",
    ...options
  })

  const child=spawn(
    process.execPath,
    ["genesis-v4-secure-peer-node.mjs"],
    {
      env,
      stdio:["ignore","pipe","pipe"]
    }
  )

  const record={
    name,
    child,
    exited:false,
    log:""
  }

  children.push(record)

  record.done=new Promise(resolve=>{

    child.once("close",()=>{

      record.exited=true

      resolve()
    })

    child.once("error",error=>{

      record.log+=error.message
      record.exited=true

      resolve()
    })
  })

  for(const stream of [child.stdout,child.stderr]){

    stream.on("data",data=>{

      record.log=(record.log+data).slice(-30000)
    })
  }

  return record
}

async function observe(port,identity,observer){

  const connection=await connectGenesisSecurePeer({
    host:"127.0.0.1",
    port,
    servername:"localhost",
    ca:fs.readFileSync(certFile),
    publicKeyHex:identity.publicKeyHex
  },{
    identity:observer,
    trustedPeers:new Set([
      identity.publicKeyHex
    ])
  })

  observers.push(connection)

  return connection
}

function status(connection){

  return connection.request({
    method:"GET",
    path:"/v1/status"
  })
}

function pass(message){

  console.log("PASS:",message)
}

try{

  execFileSync("openssl",[
    "req","-x509",
    "-newkey","rsa:2048",
    "-nodes",
    "-days","1",
    "-subj","/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1",
    "-keyout",keyFile,
    "-out",certFile
  ],{stdio:"ignore"})

  const dirs={}

  const identities={}

  for(const name of ["A","B","C"]){

    dirs[name]=path.join(root,name)

    fs.mkdirSync(dirs[name],{mode:0o700})

    identities[name]=loadOrCreatePeerIdentity(
      path.join(dirs[name],"peer-identity.json")
    )
  }

  const observer=loadOrCreatePeerIdentity(
    path.join(root,"observer.json")
  )

  const unavailableIdentity=loadOrCreatePeerIdentity(
    path.join(root,"unavailable-seed.json")
  )

  saveTrustedPeers(
    path.join(dirs.A,"trusted-peers.json"),
    new Set([observer.publicKeyHex])
  )

  for(const name of ["B","C"]){

    saveTrustedPeers(
      path.join(dirs[name],"trusted-peers.json"),
      new Set([
        observer.publicKeyHex,
        identities.A.publicKeyHex,
        unavailableIdentity.publicKeyHex
      ])
    )
  }

  const portA=await freePort()
  const portB=await freePort()
  const portC=await freePort()
  const duplexPort=await freePort()

  pass("Three independent identities prepared")

  const a=launch("A",dirs.A,portA,{
    GENESIS_DUPLEX_MODE:"listen",
    GENESIS_DUPLEX_PORT:String(duplexPort),
    GENESIS_DUPLEX_ADMISSION_MODE:"permissionless"
  })

  await waitFor(
    ()=>a.log.includes("Online mining enabled: SIGUSR2"),
    "Bootstrap startup"
  )

  const rpcA=await observe(
    portA,identities.A,observer
  )

  a.child.kill("SIGUSR2")

  await waitFor(async()=>{

    const s=await status(rpcA)

    return s.height===1

  },"Bootstrap first block")

  pass("Bootstrap independently mined initial block")

  const unavailablePort=await freePort()

  console.log(
    "Unavailable first bootstrap port:",
    unavailablePort
  )

  const endpoint=JSON.stringify([{
    host:"127.0.0.1",
    port:unavailablePort,
    servername:"localhost",
    caFile:certFile,
    publicKeyHex:unavailableIdentity.publicKeyHex
  },{
    host:"127.0.0.1",
    port:duplexPort,
    servername:"localhost",
    caFile:certFile,
    publicKeyHex:identities.A.publicKeyHex
  }])

  const started=Date.now()

  const b=launch("B",dirs.B,portB,{
    GENESIS_DUPLEX_MODE:"connect",
    GENESIS_SECURE_SYNC_PEERS:endpoint
  })

  const c=launch("C",dirs.C,portC,{
    GENESIS_DUPLEX_MODE:"connect",
    GENESIS_SECURE_SYNC_PEERS:endpoint
  })

  await waitFor(
    ()=>[b,c].every(record=>
      record.log.includes("Online mining enabled: SIGUSR2")
    ),
    "Client startup"
  )

  const rpcB=await observe(
    portB,identities.B,observer
  )

  const rpcC=await observe(
    portC,identities.C,observer
  )

  await waitFor(async()=>{

    const states=await Promise.all([
      status(rpcA),
      status(rpcB),
      status(rpcC)
    ])

    return states.every(s=>
      s.height===1 &&
      s.lastBlockHash===states[0].lastBlockHash
    )

  },"Initial three-node consensus")

  pass("Both clients synchronized through fallback seed")

  b.child.kill("SIGUSR2")

  const second=await waitFor(async()=>{

    const states=await Promise.all([
      status(rpcA),
      status(rpcB),
      status(rpcC)
    ])

    return states.every(s=>
      s.height===2 &&
      s.lastBlockHash===states[0].lastBlockHash
    )?states:null

  },"Forwarding from B through A to C")

  pass("Node B mined block 2")
  pass("Bootstrap accepted and forwarded block 2")
  pass("Node C received block without polling")

  c.child.kill("SIGUSR2")

  const final=await waitFor(async()=>{

    const states=await Promise.all([
      status(rpcA),
      status(rpcB),
      status(rpcC)
    ])

    return states.every(s=>
      s.height===3 &&
      s.lastBlockHash===states[0].lastBlockHash
    )?states:null

  },"Forwarding from C through A to B")

  pass("Node C independently mined block 3")
  pass("Node B received forwarded block")

  assert(Date.now()-started<55000,
    "Test exceeded event-driven verification window")

  for(const state of final){

    assert.equal(
      state.cumulativeWork,
      final[0].cumulativeWork
    )

    assert.equal(
      state.totalSupply,
      final[0].totalSupply
    )
  }

  pass("All three nodes agree on cumulative work")
  pass("All three nodes agree on monetary supply")

  console.log("===== FINAL THREE-NODE NETWORK =====")
  console.log("Node A height:",final[0].height)
  console.log("Node B height:",final[1].height)
  console.log("Node C height:",final[2].height)
  console.log("Shared tip:",final[0].lastBlockHash)
  console.log("Elapsed ms:",Date.now()-started)
  console.log("Polling interval: 60000 ms")
  console.log("Central mining gateway used: NO")
  console.log("RESULT: THREE-NODE BOOTSTRAP FAILOVER PASSED")

}catch(error){

  for(const record of children){

    console.error(
      "NODE DIAGNOSTICS:",record.name,
      "\n",record.log
    )
  }

  throw error

}finally{

  for(const connection of observers){

    connection.close()
  }

  for(const record of children){

    if(!record.exited){

      record.child.kill("SIGTERM")
    }
  }

  await Promise.race([
    Promise.all(children.map(r=>r.done)),
    sleep(3000)
  ])

  for(const record of children){

    if(!record.exited){

      record.child.kill("SIGKILL")
    }
  }

  await Promise.all(children.map(r=>r.done))

  fs.rmSync(root,{
    recursive:true,
    force:true
  })
}
