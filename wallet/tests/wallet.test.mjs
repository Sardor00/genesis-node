import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createWallet,
  encryptWallet,
  unlockWallet,
  saveWallet,
  loadWallet
} from "../engine/wallet-vault.mjs";

import {
  createV4SignedTransaction,
  deriveV4AddressFromPublicKey,
  publicKeyHexFromPrivateKey
} from "../engine/genesis-v4-wallet-transaction.mjs";

import {
  verifyTransaction,
  transactionId
} from "../engine/genesis-v4-transaction.mjs";

const password = crypto.randomBytes(24).toString("hex");

const alice = createWallet(password);
const bob = createWallet(password);

test("Generate valid and unique GENESIS wallets", () => {
  assert.match(alice.address, /^TGEN4[A-F0-9]{48}$/);
  assert.match(bob.address, /^TGEN4[A-F0-9]{48}$/);
  assert.notEqual(alice.address, bob.address);
});

test("Encrypted wallet contains no plaintext private key", () => {
  assert.equal(alice.privateKey, undefined);
  assert.equal(alice.cipher, "aes-256-gcm");
  assert.ok(alice.ciphertext);
});

test("Correct password restores original address", () => {
  const key = unlockWallet(alice, password);

  assert.equal(
    deriveV4AddressFromPublicKey(
      publicKeyHexFromPrivateKey(key)
    ),
    alice.address
  );
});

test("Incorrect password is rejected", () => {
  assert.throws(
    () => unlockWallet(alice, "incorrect-password"),
    /Incorrect password or corrupted wallet/
  );
});

test("Tampered authentication tag is rejected", () => {
  const damaged = structuredClone(alice);

  damaged.tag =
    (damaged.tag[0] === "0" ? "1" : "0") +
    damaged.tag.slice(1);

  assert.throws(
    () => unlockWallet(damaged, password)
  );
});

test("Tampered ciphertext is rejected", () => {
  const damaged = structuredClone(alice);

  damaged.ciphertext =
    (damaged.ciphertext[0] === "0" ? "1" : "0") +
    damaged.ciphertext.slice(1);

  assert.throws(
    () => unlockWallet(damaged, password)
  );
});

test("Changing wallet address invalidates vault", () => {
  const damaged = {
    ...alice,
    address: bob.address
  };

  assert.throws(
    () => unlockWallet(damaged, password)
  );
});

test("Short passwords are rejected", () => {
  assert.throws(
    () => createWallet("123456")
  );
});

test("Existing Ed25519 key can be encrypted", () => {
  const { privateKey } =
    crypto.generateKeyPairSync("ed25519");

  const expected = deriveV4AddressFromPublicKey(
    publicKeyHexFromPrivateKey(privateKey)
  );

  const vault = encryptWallet(privateKey, password);

  assert.equal(vault.address, expected);
  assert.equal(
    publicKeyHexFromPrivateKey(
      unlockWallet(vault, password)
    ),
    publicKeyHexFromPrivateKey(privateKey)
  );
});

test("Repeated encryption uses unique salts and IVs", () => {
  const key = unlockWallet(alice, password);

  const second = encryptWallet(key, password);

  assert.equal(second.address, alice.address);
  assert.notEqual(second.salt, alice.salt);
  assert.notEqual(second.iv, alice.iv);
  assert.notEqual(second.ciphertext, alice.ciphertext);
});

test("Encrypted wallet persists securely to disk", () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), "genesis-wallet-test-")
  );

  try {
    const filename = path.join(dir, "alice.vault.json");

    saveWallet(filename, alice);

    const restored = loadWallet(filename);

    assert.deepEqual(restored, alice);

    assert.equal(
      fs.statSync(filename).mode & 0o777,
      0o600
    );

    assert.throws(
      () => saveWallet(filename, bob),
      { code: "EEXIST" }
    );

    assert.deepEqual(loadWallet(filename), alice);

    assert.ok(unlockWallet(restored, password));
  } finally {
    fs.rmSync(dir, {
      recursive: true,
      force: true
    });
  }
});

test("Unlocked wallet signs valid V4 transaction", () => {
  const tx = createV4SignedTransaction({
    privateKey: unlockWallet(alice, password),
    recipient: bob.address,
    amountUnits: "100000000",
    feeUnits: "1000",
    nonce: 1
  });

  assert.equal(tx.sender, alice.address);
  assert.equal(tx.recipient, bob.address);
  assert.equal(tx.chainId, "GENESIS-V4-TESTNET-1");

  assert.equal(verifyTransaction(tx), true);
  assert.match(transactionId(tx), /^[0-9a-f]{64}$/);
});

test("Modified signed transaction is rejected", () => {
  const tx = createV4SignedTransaction({
    privateKey: unlockWallet(alice, password),
    recipient: bob.address,
    amountUnits: "100000000",
    feeUnits: "1000",
    nonce: 1
  });

  tx.amountUnits = "900000000";

  assert.throws(() => verifyTransaction(tx));
});

test("Invalid recipient checksum is rejected", () => {
  const invalid = bob.address.slice(0, -1) +
    (bob.address.at(-1) === "0" ? "1" : "0");

  assert.throws(() => createV4SignedTransaction({
    privateKey: unlockWallet(alice, password),
    recipient: invalid,
    amountUnits: "100000000",
    nonce: 1
  }));
});
