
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
    miningAddress,syncPeers=[]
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
    GENESIS_SYNC_INTERVAL_MS: "1000"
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

  console.log("===== PREPARE INDEPENDENT NODE IDENTITIES =====")

  const walletA=wallet()
  const walletB=wallet()

  assert.notEqual(
    walletA.address,walletB.address
  )

  const nodeA=openNode(directoryA,0)
  const nodeB=openNode(directoryB,0)

  assert.equal(nodeA.getStatus().height,0)
  assert.equal(nodeB.getStatus().height,0)

  const identityA=loadOrCreatePeerIdentity(
    path.join(directoryA,"peer-identity.json")
  )

  const identityB=loadOrCreatePeerIdentity(
    path.join(directoryB,"peer-identity.json")
  )

  const observer=createPeerIdentity()

  assert.notEqual(
    identityA.publicKeyHex,
    identityB.publicKeyHex
  )

  saveTrustedPeers(
    path.join(directoryA,"trusted-peers.json"),
    new Set([
      identityB.publicKeyHex,
      observer.publicKeyHex
    ])
  )

  saveTrustedPeers(
    path.join(directoryB,"trusted-peers.json"),
    new Set([
      identityA.publicKeyHex,
      observer.publicKeyHex
    ])
  )

  pass("Independent persistent identities created")

  closeNode(nodeA)
  closeNode(nodeB)

  pass("Both initial ledger ownership locks released")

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

  do{
    portB=await reservePort()
  }while(portA===portB)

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

  const observerTrust=new Set([
    identityA.publicKeyHex,
    identityB.publicKeyHex
  ])

  console.log("===== START INDEPENDENT FULL NODE PROCESSES =====")

  let processA=await startProcess(
    directoryA,endpointA,
    [endpointB],walletA.address
  )

  let processB=await startProcess(
    directoryB,endpointB,
    [endpointA],walletB.address
  )

  assert.notEqual(
    processA.child.pid,
    processB.child.pid
  )

  console.log("Node A PID:",processA.child.pid)
  console.log("Node B PID:",processB.child.pid)

  pass("Two separate operating-system processes running")

  let clientA=await connect(
    endpointA,observer,observerTrust
  )

  let clientB=await connect(
    endpointB,observer,observerTrust
  )

  assert.equal((await status(clientA)).height,0)
  assert.equal((await status(clientB)).height,0)

  pass("Both processes independently authenticated")

  for(const record of [processA,processB]){

    assert(!record.output.includes(
      "Secure upstream synchronization enabled"
    ))
  }

  pass("Periodic fallback disabled during propagation test")

  console.log("===== AUTONOMOUS PROCESS A MINING =====")

  assert(processA.child.kill("SIGUSR2"))

  const firstA=await waitHeight(
    clientA,1,processA
  )

  const firstB=await waitHeight(
    clientB,1,processB
  )

  assert.equal(
    firstA.lastBlockHash,
    firstB.lastBlockHash
  )

  await waitFor(()=>
    processA.output.includes(
      "BLOCK RELAY QUEUED: 1"
    )
  )

  pass("Process A independently mined block 1")
  pass("Process B automatically received block 1")

  console.log("===== AUTONOMOUS PROCESS B MINING =====")

  assert(processB.child.kill("SIGUSR2"))

  const secondB=await waitHeight(
    clientB,2,processB
  )

  const secondA=await waitHeight(
    clientA,2,processA
  )

  assert.equal(
    secondA.lastBlockHash,
    secondB.lastBlockHash
  )

  await waitFor(()=>
    processB.output.includes(
      "BLOCK RELAY QUEUED: 1"
    )
  )

  pass("Process B independently mined block 2")
  pass("Process A automatically received block 2")

  console.log("===== SIMULATE OFFLINE PEER =====")

  clientB.close()

  await stopProcess(processB)

  pass("Process B completely stopped")

  assert(processA.child.kill("SIGUSR2"))

  const thirdA=await waitHeight(
    clientA,3,processA
  )

  await waitFor(()=>
    processA.output.includes("Block height: 3")
  )

  pass("Process A mined successfully while peer offline")

  const expectedTip=thirdA.lastBlockHash

  console.log("===== RESTART WITHOUT ANNOUNCEMENT RETRIES =====")

  clientA.close()

  await stopProcess(processA)

  processA=await startProcess(
    directoryA,endpointA,
    [],walletA.address
  )

  clientA=await connect(
    endpointA,observer,observerTrust
  )

  assert.equal(
    (await status(clientA)).lastBlockHash,
    expectedTip
  )

  assert.equal(
    clientA.peer.peerPublicKeyHex,
    identityA.publicKeyHex
  )

  pass("Process A restarted with original identity and block")

  console.log("===== AUTOMATIC PERIODIC FALLBACK =====")

  processB=await startProcess(
    directoryB,endpointB,
    [],walletB.address,[endpointA]
  )

  clientB=await connect(
    endpointB,observer,observerTrust
  )

  assert.equal(
    clientB.peer.peerPublicKeyHex,
    identityB.publicKeyHex
  )

  pass("Process B preserved original peer identity")

  const recovered=await waitHeight(
    clientB,3,processB
  )

  assert.equal(
    recovered.lastBlockHash,
    expectedTip
  )

  await waitFor(()=>
    processB.output.includes(
      "MULTI-PEER SYNC SUCCESS:"
    ),
    30000
  )

  pass("Process B automatically recovered missed block")

  assert.equal(
    String(recovered.cumulativeWork),
    String(thirdA.cumulativeWork)
  )

  pass("Both processes reached identical cumulative work")

  console.log("===== VERIFY GRACEFUL SHUTDOWN =====")

  clientA.close()
  clientB.close()

  await stopProcess(processA)
  await stopProcess(processB)

  pass("Both full-node processes stopped cleanly")

  console.log("===== INDEPENDENT PERSISTENT LEDGER VERIFICATION =====")

  const expectedRewardA=
    BigInt(subsidyAtHeight(1))+
    BigInt(subsidyAtHeight(3))

  const expectedRewardB=
    BigInt(subsidyAtHeight(2))

  let expectedState=null

  for(const directory of [
    directoryA,directoryB
  ]){

    const node=openNode(directory,0)

    const independent=verifyIndependentChain(
      node.chainHistory
    )

    const current=node.getStatus()

    assert.equal(current.height,3)

    assert.equal(
      independent.tipHash,
      expectedTip
    )

    assert.equal(
      current.lastBlockHash,
      expectedTip
    )

    assert.equal(
      String(independent.cumulativeWork),
      String(current.cumulativeWork)
    )

    assert.deepEqual(
      independent.state,node.state
    )

    assert.equal(
      BigInt(node.state.balances[walletA.address]),
      expectedRewardA
    )

    assert.equal(
      BigInt(node.state.balances[walletB.address]),
      expectedRewardB
    )

    if(expectedState){

      assert.deepEqual(node.state,expectedState)

    }else{

      expectedState=structuredClone(node.state)
    }

    closeNode(node)
  }

  pass("Both persistent ledgers independently verified")
  pass("All autonomous mining rewards verified")
  pass("Both ledgers retain identical final state")

  console.log("===== FINAL INDEPENDENT NETWORK =====")

  console.log("Node A final height: 3")
  console.log("Node B final height: 3")
  console.log("Shared tip:",expectedTip)

  console.log(
    "Node A reward units:",
    expectedRewardA.toString()
  )

  console.log(
    "Node B reward units:",
    expectedRewardB.toString()
  )

  console.log("Central gateway used: NO")
  console.log("Independent process launches: 4")
  console.log("TOTAL CHECKS PASSED:",checks)

  console.log(
    "RESULT: INDEPENDENT FULL NODE PROCESSES PASSED"
  )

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
