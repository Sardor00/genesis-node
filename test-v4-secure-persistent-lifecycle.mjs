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
  path.join(os.tmpdir(), "gen-v4-persistent-lifecycle-")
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

try {
  console.log("===== PERSISTENT TRANSACTION LIFECYCLE =====");

  const sender = wallet();
  const recipient = wallet();

  let nodeA = openNode(directoryA, 1000);
  let nodeB = openNode(directoryB, 1000);

  assert.equal(nodeA.getStatus().height, 0);
  assert.equal(nodeB.getStatus().height, 0);

  pass("Two independent persistent nodes initialized");

  mineNextBlock(nodeA, {
    miner: sender.address
  });

  assert.equal(
    nodeA.state.balances[sender.address],
    "100000000"
  );

  pass("Temporary wallet funded with 1 GEN");

  const keyFile = path.join(root, "key.pem");
  const certFile = path.join(root, "cert.pem");

  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048",
    "-nodes",
    "-keyout", keyFile,
    "-out", certFile,
    "-days", "1",
    "-subj", "/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1"
  ], { stdio: "ignore" });

  const key = fs.readFileSync(keyFile);
  const cert = fs.readFileSync(certFile);

  const identityA = createPeerIdentity();
  const identityB = createPeerIdentity();

  assert.notEqual(
    identityA.publicKeyHex,
    identityB.publicKeyHex
  );

  const trustA = new Set([
    identityB.publicKeyHex
  ]);

  const trustB = new Set([
    identityA.publicKeyHex
  ]);

  let managerA;
  let managerB;

  let announcementsA = 0;
  let announcementsB = 0;

  const serviceA = createGenesisSecurePeerService(
    nodeA, {
      key,
      cert,
      identity: identityA,
      trustedPeers: trustA,

      onTransactionAnnouncement(message) {
        announcementsA++;

        return managerA.handleAnnouncement(message);
      }
    }
  );

  services.push(serviceA);

  const serviceB = createGenesisSecurePeerService(
    nodeB, {
      key,
      cert,
      identity: identityB,
      trustedPeers: trustB,

      onTransactionAnnouncement(message) {
        announcementsB++;

        assert.equal(
          message.fromPeerKey,
          identityA.publicKeyHex
        );

        return managerB.handleAnnouncement(message);
      }
    }
  );

  services.push(serviceB);

  const addressA = await serviceA.listen();
  const addressB = await serviceB.listen();

  const endpointA = {
    host: "127.0.0.1",
    port: addressA.port,
    servername: "localhost",
    ca: cert,
    publicKeyHex: identityA.publicKeyHex
  };

  const endpointB = {
    host: "127.0.0.1",
    port: addressB.port,
    servername: "localhost",
    ca: cert,
    publicKeyHex: identityB.publicKeyHex
  };

  pass("Independent authenticated TLS services started");

  const syncConnection = await connectGenesisSecurePeer(
    endpointA, {
      identity: identityB,
      trustedPeers: trustB
    }
  );

  connections.push(syncConnection);

  await syncFromSecurePeer(nodeB, syncConnection);

  assert.equal(nodeB.getStatus().height, 1);

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    nodeB.getStatus().lastBlockHash
  );

  pass("Node B synchronized funded blockchain");

  assert.deepEqual(nodeA.state, nodeB.state);

  pass("Both nodes have identical confirmed state");

  managerA = new GenesisSecurePeerManager({
    node: nodeA,
    identity: identityA,
    trustedPeers: trustA,
    peers: [endpointB],
    onError: error => gossipErrors.push(error)
  });

  managers.push(managerA);

  managerB = new GenesisSecurePeerManager({
    node: nodeB,
    identity: identityB,
    trustedPeers: trustB,
    peers: [endpointA],
    onError: error => gossipErrors.push(error)
  });

  managers.push(managerB);

  const transaction = signTransaction(
    sender, recipient, 1
  );

  const txId = transactionId(transaction);

  assert.equal(
    nodeA.getMempoolTransaction(txId),
    null
  );

  assert.equal(
    nodeB.getMempoolTransaction(txId),
    null
  );

  pass("Both mempools initially empty");

  let acceptedA = 0;
  let acceptedB = 0;

  nodeA.onTransactionAccepted(id => {
    assert.equal(id, txId);
    acceptedA++;
  });

  nodeB.onTransactionAccepted(id => {
    assert.equal(id, txId);
    acceptedB++;
  });

  const admission = nodeA.submitTransaction(transaction);

  assert.equal(
    admission.accepted,
    true,
    JSON.stringify(admission)
  );

  assert.equal(admission.id, txId);

  pass("Real signed transaction accepted by Node A");

  await waitFor(
    () => nodeB.getMempoolTransaction(txId) !== null
  );

  pass("Transaction automatically propagated to Node B");

  assert.deepEqual(
    nodeA.getMempoolTransaction(txId),
    transaction
  );

  assert.deepEqual(
    nodeB.getMempoolTransaction(txId),
    transaction
  );

  pass("Both mempools contain identical transaction");

  assert.equal(
    transactionId(nodeB.getMempoolTransaction(txId)),
    txId
  );

  pass("Receiving node preserves exact transaction ID");

  assert.equal(acceptedA, 1);
  assert.equal(acceptedB, 1);

  pass("Each node emits exactly one acceptance event");

  await waitFor(() =>
    managerA.getRetryStatus().queued === 0 &&
    managerB.getRetryStatus().queued === 0 &&
    managerA.getRetryStatus().running === 0 &&
    managerB.getRetryStatus().running === 0
  );

  pass("Automatic retry queues drained");

  await new Promise(
    resolve => setTimeout(resolve, 500)
  );

  assert.equal(announcementsA, 0);
  assert.equal(announcementsB, 1);

  pass("No redundant announcement returned to source");

  assert.equal(gossipErrors.length, 0);

  pass("No gossip errors or retry failures");

  assert(
    fs.existsSync(path.join(directoryA, "mempool.json"))
  );

  assert(
    fs.existsSync(path.join(directoryB, "mempool.json"))
  );

  pass("Both persistent mempool files exist");

  assert.deepEqual(nodeA.state, nodeB.state);

  assert.equal(
    nodeB.state.balances[sender.address],
    "100000000"
  );

  pass("Unconfirmed transaction leaves confirmed state unchanged");

  assert.equal(
    nodeA.getMiningTransactions().length,
    1
  );

  assert.equal(
    nodeB.getMiningTransactions().length,
    1
  );

  pass("Transaction is executable on both nodes");


  console.log();
  console.log("===== FIRST PERSISTENT RESTART =====");

  const originalState = structuredClone(nodeA.state);
  const originalChain = structuredClone(nodeA.chainHistory);

  async function stopNetworking() {
    for (const manager of managers) {
      await manager.close();
    }

    for (const connection of connections) {
      connection.close();
    }

    for (const service of services) {
      await service.close();
    }

    managers.length = 0;
    connections.length = 0;
    services.length = 0;
  }

  await stopNetworking();

  pass("All secure networking operations drained");

  closeNode(nodeA);
  closeNode(nodeB);

  pass("Both persistent nodes closed cleanly");

  nodeA = openNode(directoryA, 1000);
  nodeB = openNode(directoryB, 1000);

  for (const node of [nodeA, nodeB]) {
    assert.deepEqual(node.state, originalState);
    assert.deepEqual(node.chainHistory, originalChain);
    assert.equal(node.getStatus().height, 1);
  }

  pass("Both nodes restore identical confirmed blockchain");

  for (const node of [nodeA, nodeB]) {
    assert.equal(
      node.getMempoolStatus().transactionCount,
      1
    );

    assert.deepEqual(
      node.getMempoolTransaction(txId),
      transaction
    );

    assert.equal(
      transactionId(node.getMempoolTransaction(txId)),
      txId
    );
  }

  pass("Both nodes restore exact signed transaction");

  for (const node of [nodeA, nodeB]) {
    assert.equal(
      node.getMiningTransactions().length,
      1
    );
  }

  pass("Restored transactions remain executable");

  console.log();
  console.log("===== MINING RESTORED TRANSACTION =====");

  const mined = mineNextBlock(nodeA, {
    miner: sender.address
  });

  assert.equal(mined.transactionsMined, 1);
  assert.equal(nodeA.getStatus().height, 2);
  assert.equal(nodeA.getStatus().cumulativeWork, "512");

  pass("Restored transaction mined into block 2");

  assert.equal(
    nodeA.state.balances[sender.address],
    "199999975"
  );

  assert.equal(
    nodeA.state.balances[recipient.address],
    "25"
  );

  assert.equal(nodeA.state.nonces[sender.address], 1);
  assert.equal(nodeA.state.totalSupply, "200000000");
  assert.equal(nodeA.state.pendingFees, "0");

  pass("Mining reward, payment, fee and nonce are correct");

  assert.equal(
    nodeA.getMempoolTransaction(txId),
    null
  );

  assert.equal(
    nodeA.getMempoolStatus().transactionCount,
    0
  );

  pass("Miner removes confirmed transaction from mempool");

  assert.deepEqual(
    nodeB.getMempoolTransaction(txId),
    transaction
  );

  assert.deepEqual(nodeB.state, originalState);

  pass("Unsynchronized peer retains unconfirmed transaction");

  console.log();
  console.log("===== SECURE BLOCK SYNCHRONIZATION =====");

  const restartedService =
    createGenesisSecurePeerService(nodeA, {
      host: "127.0.0.1",
      port: 0,
      key,
      cert,
      identity: identityA,
      trustedPeers: trustA
    });

  services.push(restartedService);

  const restartedAddress =
    await restartedService.listen();

  const restartedConnection =
    await connectGenesisSecurePeer(
      {
        host: "127.0.0.1",
        port: restartedAddress.port,
        servername: "localhost",
        ca: cert,
        publicKeyHex: identityA.publicKeyHex
      },
      {
        identity: identityB,
        trustedPeers: trustB
      }
    );

  connections.push(restartedConnection);

  pass("Authenticated TLS restored after node restart");

  const syncResult = await syncFromSecurePeer(
    nodeB,
    restartedConnection
  );

  assert.equal(syncResult.synchronized, true);
  assert.equal(nodeB.getStatus().height, 2);

  pass("Second node synchronizes newly mined block");

  assert.deepEqual(nodeA.chainHistory, nodeB.chainHistory);
  assert.deepEqual(nodeA.state, nodeB.state);

  assert.equal(
    nodeA.getStatus().lastBlockHash,
    nodeB.getStatus().lastBlockHash
  );

  pass("Both nodes converge on identical confirmed state");

  for (const node of [nodeA, nodeB]) {
    assert.equal(
      node.getMempoolTransaction(txId),
      null
    );

    assert.equal(
      node.getMempoolStatus().transactionCount,
      0
    );

    assert.equal(
      node.getMiningTransactions().length,
      0
    );
  }

  pass("Confirmed transaction removed from both mempools");

  for (const node of [nodeA, nodeB]) {
    const duplicate = node.submitTransaction(transaction);
    assert.equal(duplicate.accepted, false);
  }

  pass("Both nodes reject confirmed transaction replay");

  console.log();
  console.log("===== FINAL PERSISTENT RESTART =====");

  const finalState = structuredClone(nodeA.state);
  const finalChain = structuredClone(nodeA.chainHistory);

  await stopNetworking();

  closeNode(nodeA);
  closeNode(nodeB);

  nodeA = openNode(directoryA, 1000);
  nodeB = openNode(directoryB, 1000);

  for (const node of [nodeA, nodeB]) {
    assert.deepEqual(node.state, finalState);
    assert.deepEqual(node.chainHistory, finalChain);
    assert.equal(node.getStatus().height, 2);
    assert.equal(node.getStatus().cumulativeWork, "512");
  }

  pass("Confirmed blockchain survives second restart");

  for (const node of [nodeA, nodeB]) {
    assert.equal(
      node.getMempoolStatus().transactionCount,
      0
    );

    assert.equal(
      node.getMempoolTransaction(txId),
      null
    );

    assert.equal(
      node.getMiningTransactions().length,
      0
    );
  }

  pass("Confirmed transaction cannot reappear after restart");

  for (const node of [nodeA, nodeB]) {
    assert.equal(
      node.submitTransaction(transaction).accepted,
      false
    );
  }

  pass("Replay protection survives restart");

  assert.deepEqual(nodeA.state, nodeB.state);

  pass("Final persistent consensus state is identical");

  console.log();
  console.log("Final sender balance:",
    nodeA.state.balances[sender.address]);
  console.log("Final recipient balance:",
    nodeA.state.balances[recipient.address]);
  console.log("Final supply:", nodeA.state.totalSupply);
  console.log("Final cumulative work:",
    nodeA.getStatus().cumulativeWork);
  console.log("Final mempool A:",
    nodeA.getMempoolStatus().transactionCount);
  console.log("Final mempool B:",
    nodeB.getMempoolStatus().transactionCount);

  console.log("Transaction ID:", txId);

  console.log("Node A height:", nodeA.getStatus().height);
  console.log("Node B height:", nodeB.getStatus().height);

  console.log();
  console.log("====================================");
  console.log(`ALL ${checks} PERSISTENT LIFECYCLE CHECKS PASSED`);
  console.log("====================================");

} finally {
  for (const manager of managers) {
    await manager.close();
  }

  for (const connection of connections) {
    connection.close();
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
