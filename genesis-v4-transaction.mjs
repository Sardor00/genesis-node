import canonicalizeJCS from "canonicalize";
import crypto from "node:crypto";
import assert from "node:assert/strict";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const MAX_TRANSACTION_BYTES = 4096;
const PREFIX = Buffer.from("GENESIS-V4-TX-SIGN", "ascii");
const ID_PREFIX = Buffer.from("GENESIS-V4-TX-ID", "ascii");

const REQUIRED_FIELDS = [
  "version",
  "chainId",
  "sender",
  "senderPublicKey",
  "recipient",
  "amountUnits",
  "feeUnits",
  "nonce",
  "timestamp",
  "signature"
];

const sha256 = data =>
  crypto.createHash("sha256").update(data).digest();

function canonicalize(value) {
  const result = canonicalizeJCS(value);
  assert.equal(typeof result, "string", "JCS serialization failed");
  return result;
}
function validateAddress(address) {
  assert(/^TGEN4[A-F0-9]{48}$/.test(address),
    "Invalid testnet address");

  const payload = address.slice(5, 45);

  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();

  assert.equal(address.slice(45), checksum,
    "Invalid address checksum");
}

function deriveAddress(publicKeyHex) {
  const payload = sha256(
    Buffer.from(publicKeyHex, "hex")
  ).subarray(0, 20).toString("hex").toUpperCase();

  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();

  return "TGEN4" + payload + checksum;
}

function validateTransaction(tx) {
  assert(tx && typeof tx === "object" && !Array.isArray(tx));

  assert.deepEqual(
    Object.keys(tx).sort(),
    [...REQUIRED_FIELDS].sort(),
    "Transaction fields are missing or unexpected"
  );

  assert.equal(tx.version, 4);
  assert.equal(tx.chainId, CHAIN_ID);

  validateAddress(tx.sender);
  validateAddress(tx.recipient);

  assert(/^[A-F0-9]{64}$/.test(tx.senderPublicKey));
  assert.equal(deriveAddress(tx.senderPublicKey), tx.sender,
    "Sender public key does not match sender address");

  assert(/^[0-9a-f]{128}$/.test(tx.signature),
    "Signature must be 128 lowercase hexadecimal characters");

  assert(/^[1-9][0-9]*$/.test(tx.amountUnits),
    "Invalid amount");
  assert(/^(0|[1-9][0-9]*)$/.test(tx.feeUnits),
    "Invalid fee");

  assert(Number.isSafeInteger(tx.nonce) && tx.nonce > 0);
  assert(Number.isSafeInteger(tx.timestamp) && tx.timestamp >= 0);

  const serializedSize = Buffer.byteLength(canonicalize(tx), "utf8");
  assert(
    serializedSize <= MAX_TRANSACTION_BYTES,
    "Transaction exceeds maximum size of 4096 bytes"
  );

  return true;
}

export function verifyTransaction(tx) {
  validateTransaction(tx);

  const { signature, ...unsigned } = tx;

  const signingPayload = Buffer.concat([
    PREFIX,
    Buffer.from([0]),
    Buffer.from(canonicalize(unsigned), "utf8")
  ]);

  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(tx.senderPublicKey, "hex")
    ]),
    format: "der",
    type: "spki"
  });

  const valid = crypto.verify(
    null,
    signingPayload,
    publicKey,
    Buffer.from(signature, "hex")
  );

  assert(valid, "Invalid Ed25519 transaction signature");

  return true;
}

export function transactionId(tx) {
  validateTransaction(tx);

  return sha256(Buffer.concat([
    ID_PREFIX,
    Buffer.from([0]),
    Buffer.from(canonicalize(tx), "utf8")
  ])).toString("hex");
}
