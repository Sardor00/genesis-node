
import {
  verifyIndependentChain
} from "./genesis-v4-independent-verifier.mjs"

import {
  subsidyAtHeight
} from "./genesis-v4-state.mjs"

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import canonicalize from "canonicalize";
import { execFileSync } from "node:child_process";

import { GenesisNode } from "./genesis-v4-node.mjs";
import { mineNextBlock } from "./genesis-v4-miner.mjs";
import { transactionId } from "./genesis-v4-transaction.mjs";
import { createPeerIdentity } from "./genesis-v4-peer-auth.mjs";

import {
  createGenesisSecurePeerService,
  connectGenesisSecurePeer,
  syncFromSecurePeer
} from "./genesis-v4-secure-peer-service.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const root = fs.mkdtempSync(
  path.join(os.tmpdir(), "gen-v4-process-recovery-")
);

const genesisFile = path.resolve("genesis-v4-testnet-genesis.json");
const genesisValidator = path.resolve("genesis-v4-validate.mjs");

const directoryA = path.join(root, "node-a");
const directoryB = path.join(root, "node-b");

const sha256 = value =>
  crypto.createHash("sha256").update(value).digest();

function wallet() {
  const pair = crypto.generateKeyPairSync("ed25519");

  const publicKey = pair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex")
    .toUpperCase();

  const payload = sha256(Buffer.from(publicKey, "hex"))
    .subarray(0, 20)
    .toString("hex")
    .toUpperCase();

  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();

  return {
    address: "TGEN4" + payload + checksum,
    publicKey,
    privateKey: pair.privateKey
  };
}

function signTransaction(from, to, nonce) {
  const unsigned = {
    version: 4,
    chainId: CHAIN_ID,
    sender: from.address,
    senderPublicKey: from.publicKey,
    recipient: to.address,
    amountUnits: "25",
    feeUnits: "2",
    nonce,
    timestamp: Date.now()
  };

  const payload = Buffer.concat([
    Buffer.from("GENESIS-V4-TX-SIGN", "ascii"),
    Buffer.from([0]),
    Buffer.from(canonicalize(unsigned), "utf8")
  ]);

  return {
    ...unsigned,
    signature: crypto.sign(
      null,
      payload,
      from.privateKey
    ).toString("hex")
  };
}

function makeNode(directory, clockOffset) {
  return new GenesisNode({
    directory,
    genesisFile,
    genesisValidator,
    generationMode: true,
    maxReorgDepth: 10,
    mempoolOptions: {
      storagePath: path.join(directory, "mempool.json")
    },
    now: () => Date.now() + clockOffset
  });
}


const nodes = new Set();
const services = [];
const connections = [];

let checks = 0;

function pass(message) {
  checks++;
  console.log("PASS: " + message);
}

function openNode(directory, offset) {
  const node = makeNode(directory, offset);
  nodes.add(node);
  node.initialize();
  return node;
}

function closeNode(node) {
  node.close();
  nodes.delete(node);
}

import {
  GenesisSecurePeerManager
} from "./genesis-v4-secure-peer-manager.mjs";


const managers = [];
const gossipErrors = [];

async function waitFor(predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;

  while (!predicate()) {
    assert(
      Date.now() < deadline,
      "Timed out waiting for automatic gossip"
    );

    await new Promise(
      resolve => setTimeout(resolve, 20)
    );
  }
}

import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";

import {
  loadOrCreatePeerIdentity
} from "./genesis-v4-peer-identity.mjs";

import {
  saveTrustedPeers
} from "./genesis-v4-peer-registry.mjs";

const children = new Set();

const entrypoint = path.resolve(
  "genesis-v4-secure-peer-node.mjs"
);

async function reservePort() {
  const server = createServer();

  server.listen(0, "127.0.0.1");

  await once(server, "listening");

  const port = server.address().port;

  await new Promise((resolve, reject) =>
    server.close(error =>
      error ? reject(error) : resolve()
    )
  );

  return port;
}

function launch(
    directory,endpoint,peers,
    miningAddress,syncPeers=[],duplexMode="off",duplexPort=0
  ){
  const env = {
    ...process.env
  };

  for (const name of Object.keys(env)) {
    if (name.startsWith("GENESIS_")) {
      delete env[name];
    }
  }

  Object.assign(env, {
    GENESIS_PEER_DATA_DIR: directory,
    GENESIS_PEER_HOST: "127.0.0.1",
    GENESIS_PEER_PORT: String(endpoint.port),
    GENESIS_TLS_KEY_FILE: keyFile,
    GENESIS_TLS_CERT_FILE: certFile,
    GENESIS_SECURE_PEER_ENDPOINTS:
      JSON.stringify(peers),
    GENESIS_RECONCILIATION_INTERVAL_MS: "1000",
    GENESIS_RECONCILIATION_BATCH_SIZE: "8",
    GENESIS_MINING_ADDRESS: miningAddress,
    GENESIS_SECURE_SYNC_PEERS:
      JSON.stringify(syncPeers),
    GENESIS_SYNC_INTERVAL_MS: "1000",
    GENESIS_DUPLEX_MODE:duplexMode,
    GENESIS_DUPLEX_PORT:String(duplexPort)
  });

  const child = spawn(
    process.execPath,
    [entrypoint],
    {
      env,
      stdio: ["ignore", "pipe", "pipe"]
    }
  );

  const record = {
    child,
    output: "",
    errors: "",
    exited: false,
    result: null
  };

  children.add(record);

  child.stdout.on("data", chunk => {
    record.output += chunk.toString();
  });

  child.stderr.on("data", chunk => {
    record.errors += chunk.toString();
  });

  record.done = new Promise(resolve => {
    child.once("exit", (code, signal) => {
      record.exited = true;
      record.result = { code, signal };
      resolve(record.result);
    });

    child.once("error", error => {
      record.exited = true;
      record.result = { error };
      resolve(record.result);
    });
  });

  return record;
}

async function ready(record) {
  await waitFor(() => {
    assert.equal(
      record.exited,
      false,
      record.errors || record.output
    );

    return (
      record.output.includes(
        "GENESIS V4 TLS 1.3 secure peer node is running"
      ) &&
      record.output.includes(
        "HTTP fallback: disabled"
      )
    );
  }, 30000);
}

async function terminate(record, signal) {
  if (record.exited) {
    return record.result;
  }

  assert(record.child.kill(signal));

  await waitFor(
    () => record.exited,
    30000
  );

  return record.done;
}

async function connect(endpoint, identity, trust) {
  const connection = await connectGenesisSecurePeer(
    {
      ...endpoint,
      ca: fs.readFileSync(certFile)
    },
    {
      identity,
      trustedPeers: trust
    }
  );

  connections.push(connection);

  return connection;
}

async function status(connection) {
  return connection.request({
    method: "GET",
    path: "/v1/status"
  });
}

async function retrieve(connection, id) {
  const result = await connection.request({
    method: "POST",
    path: "/v1/messages/GET_TX",
    body: {
      version: 4,
      chainId: CHAIN_ID,
      messageType: "GET_TX",
      requestId: crypto.randomBytes(32).toString("hex"),
      payload: {
        txId: id
      }
    }
  });

  return result.payload.transaction;
}

const keyFile = path.join(root, "key.pem");
const certFile = path.join(root, "cert.pem");


async function waitHeight(connection,height,record){

  const deadline=Date.now()+30000

  while(true){

    assert(!record.exited,
      record.errors || record.output)

    const current=await status(connection)

    if(current.height===height){
      return current
    }

    assert(current.height<height)

    assert(
      Date.now()<deadline,
      "Timed out waiting for height "+height
    )

    await new Promise(
      resolve=>setTimeout(resolve,100)
    )
  }
}

async function stopProcess(record){

  const result=await terminate(
    record,"SIGTERM"
  )

  assert.equal(result.code,0)
  assert.equal(result.signal,null)

  assert(record.output.includes(
    "PASS: Blockchain ownership released"
  ))
}

async function startProcess(
  directory,endpoint,peers,address,syncPeers=[]
){

  const record=launch(
    directory,endpoint,peers,address,syncPeers
  )

  await ready(record)

  await waitFor(()=>
    record.output.includes(
      "Online mining enabled: SIGUSR2"
    ),
    30000
  )

  return record
}

try{

  const walletA=wallet()
  const walletB=wallet()

  const initialA=openNode(directoryA,0)
  const initialB=openNode(directoryB,0)

  const identityA=loadOrCreatePeerIdentity(
    path.join(directoryA,"peer-identity.json")
  )

  const identityB=loadOrCreatePeerIdentity(
    path.join(directoryB,"peer-identity.json")
  )

  const observer=createPeerIdentity()

  const trustA=new Set([
    observer.publicKeyHex,
    identityB.publicKeyHex
  ])

  const trustB=new Set([
    identityA.publicKeyHex,
    observer.publicKeyHex
  ])

  saveTrustedPeers(
    path.join(directoryA,"trusted-peers.json"),
    trustA
  )

  saveTrustedPeers(
    path.join(directoryB,"trusted-peers.json"),
    trustB
  )

  assert(trustA.has(identityB.publicKeyHex))

  closeNode(initialA)
  closeNode(initialB)

  pass("Independent identities and ledgers prepared")
  pass("Server trusts authorized pilot identity")

  execFileSync("openssl",[
    "req","-x509","-newkey","rsa:2048",
    "-nodes",
    "-keyout",keyFile,
    "-out",certFile,
    "-days","1",
    "-subj","/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1"
  ],{stdio:"ignore"})

  const portA=await reservePort()

  let portB
  let publicPort

  do{
    portB=await reservePort()
  }while(portA===portB)

  do{
    publicPort=await reservePort()
  }while(publicPort===portA ||
         publicPort===portB)

  const endpointA={
    host:"127.0.0.1",
    port:portA,
    servername:"localhost",
    caFile:certFile,
    publicKeyHex:identityA.publicKeyHex
  }

  const endpointB={
    host:"127.0.0.1",
    port:portB,
    servername:"localhost",
    caFile:certFile,
    publicKeyHex:identityB.publicKeyHex
  }

  const publicEndpoint={
    ...endpointA,
    port:publicPort
  }

  const observerTrust=new Set([
    identityA.publicKeyHex,
    identityB.publicKeyHex
  ])

  async function readyDuplex(record,mode){

    await ready(record)

    await waitFor(()=>{

      assert(!record.exited,
        record.errors || record.output)

      return record.output.includes(
        "DUPLEX runtime: "+mode
      ) && record.output.includes(
        "Online mining enabled: SIGUSR2"
      )
    },30000)
  }

  console.log("===== START FULL NODE SERVER =====")

  const processA=launch(
    directoryA,endpointA,[],
    walletA.address,[],"listen",publicPort
  )

  await readyDuplex(processA,"listen")

  const clientA=await connect(
    endpointA,observer,observerTrust
  )

  assert.equal((await status(clientA)).height,0)

  pass("Trusted duplex full-node listener started")

  assert(processA.child.kill("SIGUSR2"))

  const first=await waitHeight(
    clientA,1,processA
  )

  pass("Server independently mined initial block")


  console.log("===== VERIFY UNAUTHORIZED PEER REJECTION =====")

  await assert.rejects(()=>
    connectGenesisSecurePeer(
      {
        ...publicEndpoint,
        ca:fs.readFileSync(certFile)
      },
      {
        identity:createPeerIdentity(),
        trustedPeers:new Set([
          identityA.publicKeyHex
        ])
      }
    )
  )

  pass("Unauthorized peer rejected")

  console.log("===== START OUTBOUND MINING CLIENT =====")


  let processB=launch(
    directoryB,endpointB,[],
    walletB.address,[publicEndpoint],"connect"
  )

  await readyDuplex(processB,"connect")

  let clientB=await connect(
    endpointB,observer,observerTrust
  )

  assert.notEqual(
    processA.child.pid,
    processB.child.pid
  )

  pass("Two independent full-node processes running")

  const initialSync=await waitHeight(
    clientB,1,processB
  )

  assert.equal(
    initialSync.lastBlockHash,
    first.lastBlockHash
  )

  assert(!processB.output.includes(
    "Secure upstream synchronization enabled"
  ))

  pass("Outbound client synchronized using duplex connection")

  console.log("===== OUTBOUND CLIENT MINES =====")

  assert(processB.child.kill("SIGUSR2"))

  const second=await waitHeight(
    clientB,2,processB
  )

  const received=await waitHeight(
    clientA,2,processA
  )

  assert.equal(
    received.lastBlockHash,
    second.lastBlockHash
  )

  pass("Authorized client independently mined block 2")
  pass("Server accepted client block through duplex protocol")

  console.log("===== SERVER MINES =====")

  assert(processA.child.kill("SIGUSR2"))

  const third=await waitHeight(
    clientA,3,processA
  )

  const receivedThird=await waitHeight(
    clientB,3,processB
  )

  assert.equal(
    receivedThird.lastBlockHash,
    third.lastBlockHash
  )

  pass("Server-mined block synchronized to outbound client")

  console.log("===== CLIENT OFFLINE RECOVERY =====")

  clientB.close()

  await stopProcess(processB)

  assert(processA.child.kill("SIGUSR2"))

  const fourth=await waitHeight(
    clientA,4,processA
  )

  pass("Server continued mining while client offline")

  processB=launch(
    directoryB,endpointB,[],
    walletB.address,[publicEndpoint],"connect"
  )

  await readyDuplex(processB,"connect")

  clientB=await connect(
    endpointB,observer,observerTrust
  )

  const recovered=await waitHeight(
    clientB,4,processB
  )

  assert.equal(
    recovered.lastBlockHash,
    fourth.lastBlockHash
  )

  assert.equal(
    clientB.peer.peerPublicKeyHex,
    identityB.publicKeyHex
  )

  pass("Restarted client recovered missing block")
  pass("Original client cryptographic identity preserved")

  clientA.close()
  clientB.close()

  await stopProcess(processB)
  await stopProcess(processA)

  pass("Both duplex runtimes shut down cleanly")

  console.log("===== VERIFY PERSISTENT CONSENSUS =====")

  let expectedState=null

  const rewardA=
    BigInt(subsidyAtHeight(1))+
    BigInt(subsidyAtHeight(3))+
    BigInt(subsidyAtHeight(4))

  const rewardB=
    BigInt(subsidyAtHeight(2))

  for(const directory of [
    directoryA,directoryB
  ]){

    const node=openNode(directory,0)

    const verified=verifyIndependentChain(
      node.chainHistory
    )

    assert.equal(node.getStatus().height,4)

    assert.equal(
      verified.tipHash,
      fourth.lastBlockHash
    )

    assert.equal(
      String(verified.cumulativeWork),
      String(node.getStatus().cumulativeWork)
    )

    assert.deepEqual(verified.state,node.state)

    assert.equal(
      BigInt(node.state.balances[walletA.address]),
      rewardA
    )

    assert.equal(
      BigInt(node.state.balances[walletB.address]),
      rewardB
    )

    if(expectedState){

      assert.deepEqual(node.state,expectedState)

    }else{

      expectedState=structuredClone(node.state)
    }

    closeNode(node)
  }

  pass("Both persistent blockchains independently verified")
  pass("All four block rewards correctly recorded")

  console.log("===== FINAL DUPLEX PROCESS NETWORK =====")
  console.log("Node A height: 4")
  console.log("Node B height: 4")
  console.log("Shared tip:",fourth.lastBlockHash)
  console.log("Node A rewards:",rewardA.toString())
  console.log("Node B rewards:",rewardB.toString())
  console.log("Client preapproved by server: YES")
  console.log("Central mining gateway used: NO")
  console.log("TOTAL CHECKS PASSED:",checks)
  console.log("RESULT: TRUSTED PILOT PROCESSES PASSED")

}catch(error){

  for(const record of children){

    console.error(
      "PROCESS DIAGNOSTICS:",
      record.child.pid
    )

    console.error(record.output.slice(-5000))
    console.error(record.errors.slice(-5000))
  }

  throw error

} finally {
  for (const connection of connections) {
    connection.close();
  }

  for (const record of children) {
    if (!record.exited) {
      await terminate(record, "SIGKILL");
    }
  }

  for (const service of services) {
    await service.close();
  }

  for (const node of nodes) {
    node.close();
  }

  fs.rmSync(root, {
    recursive: true,
    force: true
  });
}
