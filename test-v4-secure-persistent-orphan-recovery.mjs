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
  path.join(os.tmpdir(), "gen-v4-real-fork-sync-")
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

try {
  console.log("===== SECURE PERSISTENT ORPHAN RECOVERY =====");

  const sender = wallet();
  const recipient = wallet();

  let nodeA = openNode(directoryA, 1000);
  let nodeB = openNode(directoryB, 10000);

  assert.equal(nodeA.getStatus().height, 0);
  assert.equal(nodeB.getStatus().height, 0);

  pass("Independent persistent nodes initialized");

  mineNextBlock(nodeA, {
    miner: sender.address
  });

  assert.equal(
    nodeA.state.balances[sender.address],
    "100000000"
  );

  pass("Temporary sender funded through mining");

  const transaction = signTransaction(
    sender,
    recipient,
    1
  );

  const txId = transactionId(transaction);

  assert.equal(
    nodeA.submitTransaction(transaction).accepted,
    true
  );

  pass("Wallet-signed transaction admitted");

  const original = mineNextBlock(nodeA, {
    miner: sender.address
  });

  assert.equal(original.transactionsMined, 1);
  assert.equal(nodeA.getStatus().height, 2);
  assert.equal(nodeA.state.nonces[sender.address], 1);

  assert.equal(
    nodeA.state.balances[recipient.address],
    "25"
  );

  assert.equal(
    nodeA.getMempoolStatus().transactionCount,
    0
  );

  pass("Original payment confirmed exactly once");

  for (let i = 0; i < 3; i++) {
    mineNextBlock(nodeB, {
      miner: sender.address
    });
  }

  assert.equal(nodeB.getStatus().height, 3);
  assert.equal(nodeB.getStatus().cumulativeWork, "768");

  assert.notEqual(
    nodeA.chainHistory[1].blockHash,
    nodeB.chainHistory[1].blockHash
  );

  pass("Independent stronger competing branch mined");

  const keyPath = path.join(root, "tls-key.pem");
  const certPath = path.join(root, "tls-cert.pem");

  execFileSync("openssl", [
    "req", "-x509",
    "-newkey", "rsa:2048",
    "-nodes",
    "-keyout", keyPath,
    "-out", certPath,
    "-days", "1",
    "-subj", "/CN=localhost",
    "-addext",
    "subjectAltName=DNS:localhost,IP:127.0.0.1"
  ], { stdio: "ignore" });

  const key = fs.readFileSync(keyPath);
  const cert = fs.readFileSync(certPath);

  const identityA = createPeerIdentity();
  const identityB = createPeerIdentity();

  async function startService(node, identity, trusted) {
    const service = createGenesisSecurePeerService(
      node,
      {
        host: "127.0.0.1",
        port: 0,
        key,
        cert,
        identity,
        trustedPeers: new Set([
          trusted.publicKeyHex
        ])
      }
    );

    services.push(service);

    return await service.listen();
  }

  async function connect(address, identity, remote) {
    const connection = await connectGenesisSecurePeer(
      {
        host: "127.0.0.1",
        port: address.port,
        servername: "localhost",
        ca: cert,
        publicKeyHex: remote.publicKeyHex
      },
      {
        identity,
        trustedPeers: new Set([
          remote.publicKeyHex
        ])
      }
    );

    connections.push(connection);

    return connection;
  }

  const addressB = await startService(
    nodeB,
    identityB,
    identityA
  );

  const connectionA = await connect(
    addressB,
    identityA,
    identityB
  );

  pass("Authenticated TLS connection established");

  const sync = await syncFromSecurePeer(
    nodeA,
    connectionA
  );

  assert.equal(sync.synchronized, true);
  assert.equal(sync.switched, true);
  assert.equal(sync.commonAncestorHeight, 0);

  pass("Stronger competing blockchain adopted");

  assert.deepEqual(nodeA.chainHistory, nodeB.chainHistory);
  assert.deepEqual(nodeA.state, nodeB.state);

  pass("Both nodes converge on identical consensus state");

  assert.equal(
    nodeA.state.balances[recipient.address] ?? "0",
    "0"
  );

  assert.equal(
    nodeA.state.nonces[sender.address] ?? 0,
    0
  );

  pass("Orphaned payment and nonce correctly rolled back");

  assert.equal(
    nodeA.getMempoolStatus().transactionCount,
    1
  );

  assert.deepEqual(
    nodeA.getMempoolTransaction(txId),
    transaction
  );

  pass("Exact signed orphan transaction recovered");

  const beforeRestart = structuredClone({
    status: nodeA.getStatus(),
    state: nodeA.state,
    chain: nodeA.chainHistory
  });

  closeNode(nodeA);

  nodeA = openNode(directoryA, 1000);

  assert.deepEqual(
    nodeA.getStatus(),
    beforeRestart.status
  );

  assert.deepEqual(nodeA.state, beforeRestart.state);
  assert.deepEqual(nodeA.chainHistory, beforeRestart.chain);

  pass("Winning blockchain survives restart before remining");

  assert.equal(
    nodeA.getMempoolStatus().transactionCount,
    1
  );

  assert.deepEqual(
    nodeA.getMempoolTransaction(txId),
    transaction
  );

  pass("Recovered orphan transaction survives restart");

  const remine = mineNextBlock(nodeA, {
    miner: sender.address
  });

  assert.equal(remine.transactionsMined, 1);
  assert.equal(nodeA.getStatus().height, 4);
  assert.equal(nodeA.getStatus().cumulativeWork, "1024");

  pass("Recovered transaction mined on winning blockchain");

  assert.equal(nodeA.state.nonces[sender.address], 1);

  assert.equal(
    nodeA.state.balances[recipient.address],
    "25"
  );

  assert.equal(
    nodeA.state.balances[sender.address],
    "399999975"
  );

  assert.equal(nodeA.state.totalSupply, "400000000");
  assert.equal(nodeA.state.pendingFees, "0");

  pass("Balances, nonce, fees and supply remain correct");

  assert.equal(
    nodeA.getMempoolStatus().transactionCount,
    0
  );

  assert.equal(
    nodeA.getMempoolTransaction(txId),
    null
  );

  pass("Confirmed transaction removed from mempool");

  const duplicate = nodeA.submitTransaction(transaction);

  assert.equal(duplicate.accepted, false);

  pass("Duplicate payment rejected");

  const addressA = await startService(
    nodeA,
    identityA,
    identityB
  );

  const connectionB = await connect(
    addressA,
    identityB,
    identityA
  );

  const finalSync = await syncFromSecurePeer(
    nodeB,
    connectionB
  );

  assert.equal(finalSync.synchronized, true);
  assert.equal(nodeB.getStatus().height, 4);

  assert.deepEqual(nodeA.chainHistory, nodeB.chainHistory);
  assert.deepEqual(nodeA.state, nodeB.state);

  pass("Second node synchronizes recovered payment");

  const expectedState = structuredClone(nodeA.state);
  const expectedChain = structuredClone(nodeA.chainHistory);
  const expectedStatus = nodeA.getStatus();

  for (const connection of connections) {
    connection.close();
  }

  for (const service of services) {
    await service.close();
  }

  connections.length = 0;
  services.length = 0;

  closeNode(nodeA);
  closeNode(nodeB);

  nodeA = openNode(directoryA, 1000);
  nodeB = openNode(directoryB, 10000);

  for (const node of [nodeA, nodeB]) {
    assert.deepEqual(node.state, expectedState);
    assert.deepEqual(node.chainHistory, expectedChain);
    assert.deepEqual(node.getStatus(), expectedStatus);

    assert.equal(
      node.getMempoolStatus().transactionCount,
      0
    );

    assert.equal(
      node.state.nonces[sender.address],
      1
    );

    assert.equal(
      node.state.balances[recipient.address],
      "25"
    );
  }

  pass("Both nodes preserve final consensus after restart");

  pass("Confirmed orphan transaction is not resurrected");

  console.log();
  console.log("===== FINAL STATUS =====");

  console.log(JSON.stringify({
    nodeAHeight: nodeA.getStatus().height,
    nodeBHeight: nodeB.getStatus().height,
    cumulativeWork: nodeA.getStatus().cumulativeWork,
    totalSupply: nodeA.state.totalSupply,
    senderBalance: nodeA.state.balances[sender.address],
    recipientBalance: nodeA.state.balances[recipient.address],
    senderNonce: nodeA.state.nonces[sender.address],
    mempoolTransactions: nodeA.getMempoolStatus().transactionCount,
    recoveredTransactionId: txId,
    winningTip: nodeA.getStatus().lastBlockHash
  }, null, 2));

  console.log();
  console.log("====================================");
  console.log(`ALL ${checks} ORPHAN RECOVERY CHECKS PASSED`);
  console.log("====================================");

} finally {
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
