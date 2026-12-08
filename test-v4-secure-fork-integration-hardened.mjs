import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { GenesisNode } from "./genesis-v4-node.mjs";
import { mineNextBlock } from "./genesis-v4-miner.mjs";
import { createPeerIdentity } from "./genesis-v4-peer-auth.mjs";
import {
  createGenesisSecurePeerService,
  connectGenesisSecurePeer,
  syncFromSecurePeer
} from "./genesis-v4-secure-peer-service.mjs";

const sha256 = value =>
  crypto.createHash("sha256").update(value).digest();

function makeWallet() {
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

  return { address: "TGEN4" + payload + checksum };
}

function makeCertificate(root) {
  const keyPath = path.join(root, "tls-key.pem");
  const certPath = path.join(root, "tls-cert.pem");

  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath,
    "-out", certPath,
    "-days", "1",
    "-subj", "/CN=localhost",
    "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"
  ], { stdio: "ignore" });

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath)
  };
}

function makeNode(directory, validator) {
  return new GenesisNode({
    directory,
    genesisFile: new URL(
      "./genesis-v4-testnet-genesis.json",
      import.meta.url
    ).pathname,
    genesisValidator: validator,
    generationMode: true,
    maxReorgDepth: 10,
    mempoolOptions: {
      storagePath: path.join(directory, "mempool.json")
    }
  });
}

test("two independent nodes select the higher-work fork over authenticated TLS", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "gen-v4-secure-fork-")
  );

  let nodeA;
  let nodeB;
  let restartedA;
  let service;
  let connection;

  try {
    const validator = new URL(
      "./genesis-v4-validate.mjs",
      import.meta.url
    ).pathname;

    const cert = makeCertificate(root);

    nodeA = makeNode(path.join(root, "node-a"), validator);
    nodeB = makeNode(path.join(root, "node-b"), validator);

    nodeA.initialize();
    nodeB.initialize();

    assert.equal(nodeA.getStatus().height, 0);
    assert.equal(nodeB.getStatus().height, 0);
    assert.equal(
      nodeA.getStatus().lastBlockHash,
      nodeB.getStatus().lastBlockHash
    );

    console.log("PASS: both independent nodes start from the same genesis");

    // Deliberately create two different branches.
    const minerA = makeWallet();
    const minerB = makeWallet();

    mineNextBlock(nodeA, { miner: minerA.address });
    mineNextBlock(nodeA, { miner: minerA.address });

    for (let i = 0; i < 3; i++) {
      mineNextBlock(nodeB, { miner: minerB.address });
    }

    assert.equal(nodeA.getStatus().height, 2);
    assert.equal(nodeB.getStatus().height, 3);

    assert.notEqual(
      nodeA.getStatus().lastBlockHash,
      nodeB.getStatus().lastBlockHash
    );

    assert.equal(nodeA.getStatus().cumulativeWork, "512");
    assert.equal(nodeB.getStatus().cumulativeWork, "768");

    console.log("PASS: nodes independently mine competing branches");
    console.log("PASS: remote branch has greater cumulative work");

    // Fresh, mutually trusted Ed25519 peer identities.
    const identityA = createPeerIdentity();
    const identityB = createPeerIdentity();

    service = createGenesisSecurePeerService(nodeB, {
      host: "127.0.0.1",
      port: 0,
      key: cert.key,
      cert: cert.cert,
      identity: identityB,
      trustedPeers: new Set([identityA.publicKeyHex])
    });

    const address = await service.listen();

    connection = await connectGenesisSecurePeer({
      host: "127.0.0.1",
      port: address.port,
      servername: "localhost",
      ca: cert.cert,
      publicKeyHex: identityB.publicKeyHex
    }, {
      identity: identityA,
      trustedPeers: new Set([identityB.publicKeyHex])
    });

    console.log("PASS: mutual Ed25519 authentication over TLS established");
    assert.equal(connection.closed(), false);

    // Synchronize A from B using the actual secure RPC implementation.
    const result = await syncFromSecurePeer(nodeA, connection);

    assert.equal(result.synchronized, true);
    assert.equal(result.switched, true);
    assert.equal(result.commonAncestorHeight, 0);
    assert.equal(nodeA.getStatus().height, 3);
    assert.equal(nodeA.getStatus().cumulativeWork, "768");

    assert.equal(
      nodeA.getStatus().lastBlockHash,
      nodeB.getStatus().lastBlockHash
    );

    assert.deepEqual(
      nodeA.chainHistory.map(block => block.blockHash),
      nodeB.chainHistory.map(block => block.blockHash)
    );

    console.log("PASS: Peer A discovers the common ancestor");
    console.log("PASS: Peer A validates and adopts the higher-work branch");
    console.log("PASS: both nodes have identical block histories");

    assert.deepEqual(nodeA.state, nodeB.state);

    assert.equal(nodeA.state.totalSupply, "300000000");

    assert.equal(
      nodeA.state.balances[minerB.address],
      "300000000"
    );

    assert.equal(
      nodeA.state.balances[minerA.address] ?? "0",
      "0"
    );

    console.log("PASS: Both nodes have identical consensus state");
    console.log("PASS: Winning mining rewards correctly applied");
    console.log("PASS: Discarded mining rewards correctly removed");

    connection.close();
    connection = null;

    // Restart A from its own durable storage and verify recovery.
    const expectedState = structuredClone(nodeA.state);
    const expectedStatus = nodeA.getStatus();

    nodeA.close();
    nodeA = null;

    restartedA = makeNode(
      path.join(root, "node-a"),
      validator
    );

    restartedA.initialize();

    assert.deepEqual(restartedA.state, expectedState);
    assert.deepEqual(restartedA.getStatus(), expectedStatus);

    console.log("PASS: Full consensus state survives restart");

    assert.equal(restartedA.getStatus().height, 3);
    assert.equal(
      restartedA.getStatus().lastBlockHash,
      nodeB.getStatus().lastBlockHash
    );
    assert.equal(restartedA.getStatus().cumulativeWork, "768");

    console.log("PASS: Peer A recovers the winning chain after restart");
    console.log("RESULT: SECURE HIGHER-WORK FORK TEST PASSED");
  } finally {
    connection?.close();
    if (service) await service.close();

    for (const node of [nodeA, nodeB, restartedA]) {
      node?.close();
    }

    fs.rmSync(root, {
      recursive: true,
      force: true
    });
  }
});
