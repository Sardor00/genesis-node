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

test("secure synchronization refuses a lower-work competing fork", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "gen-v4-weaker-fork-")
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

    const minerA = makeWallet();
    const minerB = makeWallet();

    for (let i = 0; i < 3; i++) {
      mineNextBlock(nodeA, { miner: minerA.address });
    }

    for (let i = 0; i < 2; i++) {
      mineNextBlock(nodeB, { miner: minerB.address });
    }

    const beforeState = structuredClone(nodeA.state);

    const before = {
      status: nodeA.getStatus(),
      hashes: nodeA.chainHistory.map(block => block.blockHash)
    };

    assert.equal(nodeA.getStatus().height, 3);
    assert.equal(nodeB.getStatus().height, 2);
    assert.equal(nodeA.getStatus().cumulativeWork, "768");
    assert.equal(nodeB.getStatus().cumulativeWork, "512");

    assert.notEqual(
      nodeA.getStatus().lastBlockHash,
      nodeB.getStatus().lastBlockHash
    );

    console.log("PASS: nodes have independent competing branches");
    console.log("PASS: local branch has greater cumulative work");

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

    console.log("PASS: weaker-branch peer authenticated over TLS");

    const result = await syncFromSecurePeer(nodeA, connection);

    assert.equal(result.synchronized, true);
    assert.equal(result.switched, false);
    assert.equal(nodeA.getStatus().height, 3);
    assert.equal(nodeA.getStatus().cumulativeWork, "768");
    assert.equal(
      nodeA.getStatus().lastBlockHash,
      before.status.lastBlockHash
    );

    console.log("PASS: synchronization did not replace the stronger chain");

    assert.deepEqual(
      nodeA.chainHistory.map(block => block.blockHash),
      before.hashes
    );

    assert.deepEqual(nodeA.getStatus(), before.status);
    assert.deepEqual(nodeA.state, beforeState);

    assert.equal(nodeA.state.totalSupply, "300000000");

    assert.equal(
      nodeA.state.balances[minerA.address],
      "300000000"
    );

    assert.equal(
      nodeA.state.balances[minerB.address] ?? "0",
      "0"
    );

    console.log("PASS: Stronger chain consensus state preserved");
    console.log("PASS: Original mining rewards preserved");
    console.log("PASS: Weaker fork rewards never credited");

    console.log("PASS: all committed local blocks remain unchanged");

    connection.close();
    connection = null;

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

    assert.deepEqual(restartedA.getStatus(), before.status);
    assert.deepEqual(
      restartedA.chainHistory.map(block => block.blockHash),
      before.hashes
    );

    console.log("PASS: stronger chain survives restart");
    console.log("RESULT: LOWER-WORK FORK REJECTED");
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
