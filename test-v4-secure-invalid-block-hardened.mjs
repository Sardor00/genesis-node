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

test("authenticated TLS peer cannot make node commit a corrupted block", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "gen-v4-invalid-peer-")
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

    const before = {
      status: nodeA.getStatus(),
      hashes: nodeA.chainHistory.map(block => block.blockHash)
    };

    console.log("PASS: receiving node starts from clean genesis");

    // B creates a valid block.
    mineNextBlock(nodeB, { miner: makeWallet().address });

    const validBlock = nodeB.chainHistory[1];
    const corruptedBlock = structuredClone(validBlock);

    // Change the nonce but retain the original advertised block hash.
    corruptedBlock.header.nonce =
      Number(corruptedBlock.header.nonce) + 1;

    assert.notEqual(
      corruptedBlock.header.nonce,
      validBlock.header.nonce
    );

    console.log("PASS: malicious peer prepares a corrupted block");

    // The malicious service advertises the original hash but serves
    // the corrupted block. Its TLS and peer identity are genuine.
    const maliciousNode = Object.create(nodeB);

    Object.defineProperty(maliciousNode, "chainHistory", {
      value: [nodeB.chainHistory[0], corruptedBlock],
      configurable: false
    });

    maliciousNode.getStatus = () => nodeB.getStatus();

    const identityA = createPeerIdentity();
    const identityB = createPeerIdentity();

    service = createGenesisSecurePeerService(maliciousNode, {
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

    console.log("PASS: malicious peer passes TLS and identity authentication");

    // The remote hash looks legitimate, but its downloaded block is not.
    const advertised = await connection.request({
      method: "GET",
      path: "/v1/block-hash/1"
    });

    assert.equal(advertised.blockHash, validBlock.blockHash);

    const downloaded = await connection.request({
      method: "GET",
      path: "/v1/blocks/1"
    });

    assert.notEqual(downloaded.header.nonce, validBlock.header.nonce);

    console.log("PASS: peer advertises valid hash but serves altered block");

    // Consensus validation must reject the remote block.
    await assert.rejects(
      () => syncFromSecurePeer(nodeA, connection)
    );

    console.log("PASS: corrupted block rejected during secure synchronization");

    // No committed local state may change.
    assert.deepEqual(nodeA.getStatus(), before.status);
    assert.deepEqual(
      nodeA.chainHistory.map(block => block.blockHash),
      before.hashes
    );

    console.log("PASS: receiving node's committed chain remains unchanged");

    connection.close();
    connection = null;

    // Restart and independently verify durable recovery.
    nodeA.close();
    nodeA = null;

    restartedA = makeNode(
      path.join(root, "node-a"),
      validator
    );

    restartedA.initialize();

    assert.deepEqual(restartedA.getStatus(), before.status);
    assert.deepEqual(
      restartedA.chainHistory.map(block => block.blockHash),
      before.hashes
    );

    console.log("PASS: restart confirms original chain is intact");
    console.log("RESULT: AUTHENTICATED INVALID-BLOCK ATTACK REJECTED");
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
