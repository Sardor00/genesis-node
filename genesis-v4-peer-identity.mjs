import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";

import { createPeerIdentity } from "./genesis-v4-peer-auth.mjs";

function publicKeyHexFromPrivate(privateKey) {
  const publicKey = crypto.createPublicKey(privateKey);
  const der = publicKey.export({
    format: "der",
    type: "spki"
  });

  return der.subarray(-32).toString("hex").toUpperCase();
}

function readIdentity(filePath, { readOnly = false } = {}) {
  const stat = fs.lstatSync(filePath);

  assert(
    stat.isFile() && !stat.isSymbolicLink(),
    "Peer identity must be a regular file"
  );

  if (!readOnly) {
    fs.chmodSync(filePath, 0o600);
  }

  const stored = JSON.parse(
    fs.readFileSync(filePath, "utf8")
  );

  assert.equal(stored.version, 1);
  assert.equal(typeof stored.privateKeyPem, "string");
  assert.match(stored.publicKeyHex, /^[A-F0-9]{64}$/);

  const privateKey = crypto.createPrivateKey(
    stored.privateKeyPem
  );

  assert.equal(
    privateKey.asymmetricKeyType,
    "ed25519",
    "Invalid peer private key"
  );

  const publicKeyHex = publicKeyHexFromPrivate(privateKey);

  assert.equal(
    publicKeyHex,
    stored.publicKeyHex,
    "Peer identity key mismatch"
  );

  return {
    privateKey,
    publicKeyHex
  };
}

export function loadOrCreatePeerIdentity(filePath) {
  assert(
    typeof filePath === "string" && filePath.length > 0,
    "Identity file path required"
  );

  const absolutePath = path.resolve(filePath);

  fs.mkdirSync(path.dirname(absolutePath), {
    recursive: true,
    mode: 0o700
  });

  if (fs.existsSync(absolutePath)) {
    return readIdentity(absolutePath);
  }

  const identity = createPeerIdentity();

  const privateKeyPem = identity.privateKey.export({
    format: "pem",
    type: "pkcs8"
  });

  const stored = {
    version: 1,
    publicKeyHex: identity.publicKeyHex,
    privateKeyPem
  };

  const temporaryPath =
    `${absolutePath}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;

  try {
    fs.writeFileSync(
      temporaryPath,
      JSON.stringify(stored, null, 2),
      {
        flag: "wx",
        mode: 0o600
      }
    );

    fs.copyFileSync(
      temporaryPath,
      absolutePath,
      fs.constants.COPYFILE_EXCL
    );
  } catch (error) {
    if (error.code !== "EEXIST") {
      throw error;
    }
  } finally {
    try {
      fs.unlinkSync(temporaryPath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  return readIdentity(absolutePath);
}


export function readExistingPeerIdentity(filePath) {
  assert(
    typeof filePath === "string" &&
    filePath.length > 0,
    "Identity file path required"
  );

  const absolutePath = path.resolve(filePath);

  try {
    fs.lstatSync(absolutePath);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }

  return readIdentity(
    absolutePath,
    { readOnly: true }
  );
}
