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

function launch(directory, endpoint, peers) {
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
    GENESIS_RECONCILIATION_BATCH_SIZE: "8"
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

try {
  console.log(
    "===== PRODUCTION PROCESS CRASH RECOVERY ====="
  );

  const sender = wallet();
  const recipient = wallet();

  const nodeA = openNode(directoryA, 1000);
  const nodeB = openNode(directoryB, 1000);

  mineNextBlock(nodeA, {
    miner: sender.address
  });

  const identityA = loadOrCreatePeerIdentity(
    path.join(directoryA, "peer-identity.json")
  );

  const identityB = loadOrCreatePeerIdentity(
    path.join(directoryB, "peer-identity.json")
  );

  const observer = createPeerIdentity();

  const trustA = new Set([
    identityB.publicKeyHex,
    observer.publicKeyHex
  ]);

  const trustB = new Set([
    identityA.publicKeyHex,
    observer.publicKeyHex
  ]);

  saveTrustedPeers(
    path.join(directoryA, "trusted-peers.json"),
    trustA
  );

  saveTrustedPeers(
    path.join(directoryB, "trusted-peers.json"),
    trustB
  );

  pass("Temporary identities and peer registries prepared");

  execFileSync("openssl", [
    "req", "-x509",
    "-newkey", "rsa:2048",
    "-nodes",
    "-keyout", keyFile,
    "-out", certFile,
    "-days", "1",
    "-subj", "/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1"
  ], {
    stdio: "ignore"
  });

  const seedService = createGenesisSecurePeerService(
    nodeA, {
      host: "127.0.0.1",
      port: 0,
      key: fs.readFileSync(keyFile),
      cert: fs.readFileSync(certFile),
      identity: identityA,
      trustedPeers: trustA
    }
  );

  services.push(seedService);

  const seedAddress = await seedService.listen();

  const seedConnection = await connect({
    host: "127.0.0.1",
    port: seedAddress.port,
    servername: "localhost",
    publicKeyHex: identityA.publicKeyHex
  }, identityB, trustB);

  await syncFromSecurePeer(
    nodeB,
    seedConnection
  );

  assert.deepEqual(nodeA.state, nodeB.state);

  const expectedState = structuredClone(nodeA.state);
  const expectedStatus = nodeA.getStatus();

  assert.equal(expectedStatus.height, 1);

  pass("Both persistent nodes share identical funded blockchain");

  seedConnection.close();

  await seedService.close();

  closeNode(nodeA);
  closeNode(nodeB);

  pass("Preparation releases both storage ownership locks");

  const portA = await reservePort();

  let portB;

  do {
    portB = await reservePort();
  } while (portB === portA);

  const endpointA = {
    host: "127.0.0.1",
    port: portA,
    servername: "localhost",
    caFile: certFile,
    publicKeyHex: identityA.publicKeyHex
  };

  const endpointB = {
    host: "127.0.0.1",
    port: portB,
    servername: "localhost",
    caFile: certFile,
    publicKeyHex: identityB.publicKeyHex
  };

  const observerTrust = new Set([
    identityA.publicKeyHex,
    identityB.publicKeyHex
  ]);

  const processA = launch(
    directoryA,
    endpointA,
    [endpointB]
  );

  await ready(processA);

  pass("Production sender process started");

  const clientA = await connect(
    endpointA,
    observer,
    observerTrust
  );

  const initialStatus = await status(clientA);

  assert.equal(initialStatus.height, 1);

  assert.equal(
    initialStatus.lastBlockHash,
    expectedStatus.lastBlockHash
  );

  pass("Authenticated production RPC confirms persisted chain");

  const transaction = signTransaction(
    sender, recipient, 1
  );

  const txId = transactionId(transaction);

  const admission = await clientA.request({
    method: "POST",
    path: "/v1/transactions",
    body: transaction
  });

  assert.equal(admission.accepted, true);
  assert.equal(admission.txId, txId);

  pass("Signed transaction admitted by actual production process");

  assert.deepEqual(
    await retrieve(clientA, txId),
    transaction
  );

  pass("Production RPC returns exact signed transaction");

  const mempoolFile = path.join(
    directoryA, "mempool.json"
  );

  const persisted = fs.readFileSync(mempoolFile);

  assert(persisted.length > 0);

  pass("Transaction persisted before forced termination");

  const crashResult = await terminate(
    processA,
    "SIGKILL"
  );

  assert.equal(crashResult.signal, "SIGKILL");

  pass("Production sender forcibly terminated with SIGKILL");

  assert.equal(
    processA.output.includes(
      "GENESIS V4 secure peer node stopped"
    ),
    false
  );

  pass("Crash occurred without graceful shutdown");

  clientA.close();

  assert.deepEqual(
    fs.readFileSync(mempoolFile),
    persisted
  );

  pass("Persisted mempool survives abrupt process termination");

  const recoveredA = openNode(directoryA, 0);

  assert.deepEqual(
    recoveredA.state,
    expectedState
  );

  assert.deepEqual(
    recoveredA.getMempoolTransaction(txId),
    transaction
  );

  assert.equal(
    recoveredA.getMiningTransactions().length,
    1
  );

  pass("Kernel locks released and persistent state recovered");

  closeNode(recoveredA);

  const processB = launch(
    directoryB,
    endpointB,
    [endpointA]
  );

  await ready(processB);

  pass("Production receiver process started");

  const clientB = await connect(
    endpointB,
    observer,
    observerTrust
  );

  assert.equal(
    (await status(clientB)).mempool.transactionCount,
    0
  );

  pass("Receiver has no transaction before sender restart");

  const restartedA = launch(
    directoryA,
    endpointA,
    [endpointB]
  );

  await ready(restartedA);

  pass("Production sender restarts after SIGKILL");

  assert(
    restartedA.output.includes(
      identityA.publicKeyHex
    )
  );

  pass("Original authenticated peer identity preserved");

  const restartedClientA = await connect(
    endpointA,
    observer,
    observerTrust
  );

  assert.equal(
    restartedClientA.peer.peerPublicKeyHex,
    identityA.publicKeyHex,
    "Restarted sender authenticated with an unexpected identity"
  );

  console.log(
    "PASS: Original peer identity independently verified over TLS"
  );

  assert.deepEqual(
    await retrieve(restartedClientA, txId),
    transaction
  );

  pass("Restarted production process restores exact transaction");

  const deadline = Date.now() + 30000;
  const recoveryStarted = Date.now();

  while (true) {
    const remoteStatus = await status(clientB);

    if (remoteStatus.mempool.transactionCount === 1) {
      break;
    }

    assert(
      Date.now() < deadline,
      "Timed out waiting for startup transaction propagation"
    );

    await new Promise(
      resolve => setTimeout(resolve, 100)
    );
  }

  pass("Receiver automatically recovers transaction after sender restart");

  assert.deepEqual(
    await retrieve(clientB, txId),
    transaction
  );

  pass("Recovered transaction matches original signed data");

  for (const connection of [
    restartedClientA,
    clientB
  ]) {
    const current = await status(connection);

    assert.equal(current.height, 1);

    assert.equal(
      current.lastBlockHash,
      expectedStatus.lastBlockHash
    );

    assert.equal(
      current.mempool.transactionCount,
      1
    );
  }

  pass("Both production processes retain identical chain tip and mempool count");

  console.log(
    "Observed propagation wait:",
    Date.now() - recoveryStarted,
    "ms"
  );

  restartedClientA.close();
  clientB.close();

  for (const record of [
    restartedA,
    processB
  ]) {
    const result = await terminate(
      record,
      "SIGTERM"
    );

    assert.equal(result.code, 0);
    assert.equal(result.signal, null);

    assert(
      record.output.includes(
        "PASS: Blockchain ownership released"
      )
    );
  }

  pass("Both production processes shut down cleanly");

  for (const directory of [
    directoryA,
    directoryB
  ]) {
    const reopened = openNode(directory, 0);

    assert.deepEqual(
      reopened.state,
      expectedState
    );

    assert.deepEqual(
      reopened.getMempoolTransactionIds(),
      [txId]
    );

    assert.deepEqual(
      reopened.getMempoolTransaction(txId),
      transaction
    );

    assert.equal(
      reopened.getMiningTransactions().length,
      1
    );

    closeNode(reopened);
  }

  pass("Both persistent nodes independently reopen with exact state and transaction");

  console.log("Transaction ID:", txId);
  console.log("Forced process crashes: 1");
  console.log("Successful crash recoveries: 1");
  console.log("Production process launches: 3");
  console.log("Final blockchain height: 1");

  console.log("====================================");

  console.log(
    `ALL ${checks} PROCESS RECOVERY CHECKS PASSED`
  );

  console.log("====================================");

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
