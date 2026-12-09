import crypto from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  deriveV4AddressFromPublicKey,
  publicKeyHexFromPrivateKey
} from "./genesis-v4-wallet-transaction.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";

const KDF = Object.freeze({
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024
});

function checkPassword(password) {
  assert.equal(typeof password, "string");
  assert(
    Buffer.byteLength(password, "utf8") <= 1024,
    "Password too large"
  );
}

function deriveKey(password, salt) {
  checkPassword(password);
  return crypto.scryptSync(password, salt, 32, KDF);
}

function aad(address) {
  return Buffer.from(
    `GENESIS-WALLET-VAULT-V1:${CHAIN_ID}:${address}`,
    "utf8"
  );
}

function validateVault(vault) {
  assert(vault && typeof vault === "object");

  assert.deepEqual(
    Object.keys(vault).sort(),
    [
      "version", "chainId", "address",
      "kdf", "cipher", "salt", "iv",
      "tag", "ciphertext"
    ].sort()
  );

  assert.equal(vault.version, 1);
  assert.equal(vault.chainId, CHAIN_ID);
  assert.equal(vault.kdf, "scrypt-N32768-r8-p1");
  assert.equal(vault.cipher, "aes-256-gcm");

  assert.match(vault.address, /^TGEN4[A-F0-9]{48}$/);
  assert.match(vault.salt, /^[0-9a-f]{64}$/);
  assert.match(vault.iv, /^[0-9a-f]{24}$/);
  assert.match(vault.tag, /^[0-9a-f]{32}$/);
  assert.match(vault.ciphertext, /^(?:[0-9a-f]{2}){1,512}$/);
}

export function encryptWallet(privateKey, password) {
  checkPassword(password);

  assert(
    password.length >= 12,
    "Use a password of at least 12 characters"
  );

  assert.equal(privateKey.type, "private");
  assert.equal(privateKey.asymmetricKeyType, "ed25519");

  const address = deriveV4AddressFromPublicKey(
    publicKeyHexFromPrivateKey(privateKey)
  );

  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);

  let plaintext;

  try {
    plaintext = privateKey.export({
      format: "der",
      type: "pkcs8"
    });

    const cipher = crypto.createCipheriv(
      "aes-256-gcm", key, iv,
      { authTagLength: 16 }
    );

    cipher.setAAD(aad(address));

    const encrypted = Buffer.concat([
      cipher.update(plaintext),
      cipher.final()
    ]);

    return {
      version: 1,
      chainId: CHAIN_ID,
      address,
      kdf: "scrypt-N32768-r8-p1",
      cipher: "aes-256-gcm",
      salt: salt.toString("hex"),
      iv: iv.toString("hex"),
      tag: cipher.getAuthTag().toString("hex"),
      ciphertext: encrypted.toString("hex")
    };
  } finally {
    key.fill(0);
    plaintext?.fill(0);
  }
}

export function createWallet(password) {
  const { privateKey } =
    crypto.generateKeyPairSync("ed25519");

  return encryptWallet(privateKey, password);
}

export function unlockWallet(vault, password) {
  validateVault(vault);

  const key = deriveKey(
    password,
    Buffer.from(vault.salt, "hex")
  );

  let partial;
  let final;
  let plaintext;

  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(vault.iv, "hex"),
      { authTagLength: 16 }
    );

    decipher.setAAD(aad(vault.address));

    decipher.setAuthTag(
      Buffer.from(vault.tag, "hex")
    );

    partial = decipher.update(
      Buffer.from(vault.ciphertext, "hex")
    );

    final = decipher.final();
    plaintext = Buffer.concat([partial, final]);

    const privateKey = crypto.createPrivateKey({
      key: plaintext,
      format: "der",
      type: "pkcs8"
    });

    assert.equal(
      privateKey.asymmetricKeyType,
      "ed25519"
    );

    const address = deriveV4AddressFromPublicKey(
      publicKeyHexFromPrivateKey(privateKey)
    );

    assert.equal(address, vault.address);

    return privateKey;
  } catch {
    throw new Error(
      "Incorrect password or corrupted wallet"
    );
  } finally {
    key.fill(0);
    partial?.fill(0);
    final?.fill(0);
    plaintext?.fill(0);
  }
}


export function saveWallet(filename, vault) {
  validateVault(vault);

  const data = JSON.stringify(vault, null, 2) + "\n";

  // Exclusive creation: never overwrite an existing wallet.
  const fd = fs.openSync(filename, "wx", 0o600);

  try {
    try {
      fs.writeFileSync(fd, data, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    // Clean up only the newly created file on write failure.
    try {
      fs.unlinkSync(filename);
    } catch {}
    throw error;
  }
}

export function loadWallet(filename) {
  assert(
    fs.statSync(filename).size <= 8192,
    "Wallet file too large"
  );

  const vault = JSON.parse(
    fs.readFileSync(filename, "utf8")
  );

  validateVault(vault);
  return vault;
}
