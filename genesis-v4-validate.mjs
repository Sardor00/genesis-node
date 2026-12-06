import canonicalizeJCS from "canonicalize";
import fs from "node:fs";
import { parseTree } from "jsonc-parser";
import crypto from "node:crypto";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const EXPECTED_HASH =
  "007c72cdf509189dd6e7000630fa9f7be0571d68041826d8e3b093ddb9d99910";

const EXPECTED_ROOT =
  "5fe492d28bc3941ec4f1f2c9d79d73f3c4f91f762610ada9f8a93ec738663b69";

const EXPECTED_TIMESTAMP = 1795046400000;
const EXPECTED_MINER =
  "TGEN4C5BDDFD538954B187465D43352E59ABD109CBA406EA7E0B6";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function parseStrictJson(source) {
  const errors = [];
  const root = parseTree(source, errors, {
    disallowComments: true,
    allowTrailingComma: false,
    allowEmptyContent: false
  });

  assert(root !== undefined, "Invalid or empty JSON");
  assert(errors.length === 0, "Invalid JSON syntax");

  function inspect(node) {
    if (node.type === "object") {
      const seen = new Set();

      for (const property of node.children ?? []) {
        const [key, value] = property.children ?? [];

        assert(key?.type === "string", "Invalid JSON object key");

        if (seen.has(key.value)) {
          throw new Error("Duplicate JSON key: " + key.value);
        }

        seen.add(key.value);
        inspect(value);
      }
    }

    if (node.type === "array") {
      for (const child of node.children ?? []) inspect(child);
    }
  }

  inspect(root);
  return JSON.parse(source);
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest();
}

function validateCanonicalValues(value) {
  if (typeof value === "number") {
    assert(
      Number.isSafeInteger(value) &&
      !Object.is(value, -0) &&
      value >= 0,
      "Invalid consensus integer"
    );
  } else if (Array.isArray(value)) {
    for (const item of value) validateCanonicalValues(item);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) {
      validateCanonicalValues(item);
    }
  }
}

function canonicalize(value) {
  validateCanonicalValues(value);
  const result = canonicalizeJCS(value);
  assert(typeof result === "string", "JCS serialization failed");
  return result;
}
function deriveMinerAddress(publicKeyHex) {
  assert(/^[0-9A-Fa-f]{64}$/.test(publicKeyHex),
    "Public key must be exactly 32 bytes");

  const publicKey = Buffer.from(publicKeyHex, "hex");
  const payload = sha256(publicKey).subarray(0, 20).toString("hex").toUpperCase();
  const checksumInput = Buffer.from("TGEN4" + payload, "ascii");
  const checksum = sha256(checksumInput).subarray(0, 4).toString("hex").toUpperCase();

  return "TGEN4" + payload + checksum;
}

function verifyProof(hashHex, difficulty) {
  const hashValue = BigInt("0x" + hashHex);
  const target = (1n << (256n - BigInt(difficulty))) - 1n;
  return hashValue <= target;
}

try {
  const genesis = parseStrictJson(
    fs.readFileSync("genesis-v4-testnet-genesis.json", "utf8")
  );

  const publicKeyHex = fs.readFileSync(
    "secrets/genesis-miner-public.hex", "utf8"
  ).trim();

  const header = genesis.header;

  const requiredHeaderKeys = [
    "version", "chainId", "index", "previousHash",
    "timestamp", "difficulty", "nonce",
    "transactionRoot", "miner"
  ].sort();

  assert(
    JSON.stringify(Object.keys(header).sort()) ===
    JSON.stringify(requiredHeaderKeys),
    "Genesis header has missing or unknown fields"
  );

  assert(
    JSON.stringify(Object.keys(genesis).sort()) ===
    JSON.stringify(["blockHash", "header", "transactions"].sort()),
    "Genesis block has missing or unknown fields"
  );

  assert(header.version === 4, "Incorrect block version");
  assert(header.chainId === CHAIN_ID, "Incorrect chain ID");
  assert(header.index === 0, "Genesis index must be zero");
  assert(header.previousHash === "0".repeat(64), "Invalid genesis parent");
  assert(header.timestamp === EXPECTED_TIMESTAMP, "Incorrect genesis timestamp");
  assert(header.difficulty === 8, "Incorrect genesis difficulty");
  assert(Number.isSafeInteger(header.nonce) && header.nonce >= 0,
    "Invalid mining nonce");

  assert(header.transactionRoot === EXPECTED_ROOT, "Incorrect empty Merkle root");
  assert(Array.isArray(genesis.transactions), "Transactions must be an array");
  assert(genesis.transactions.length === 0, "Genesis must contain zero transactions");

  const derivedAddress = deriveMinerAddress(publicKeyHex);

  assert(derivedAddress === EXPECTED_MINER,
    "Saved public key does not derive the configured miner address");

  assert(header.miner === derivedAddress,
    "Genesis miner address does not match its public key");

  const canonicalHeader = canonicalize(header);

  const payload = Buffer.concat([
    Buffer.from("GENESIS-V4-BLOCK", "ascii"),
    Buffer.from([0]),
    Buffer.from(canonicalHeader, "utf8")
  ]);

  const calculatedHash = sha256(payload).toString("hex");

  assert(/^[0-9a-f]{64}$/.test(genesis.blockHash),
    "Block hash must be 64 lowercase hexadecimal characters");

  assert(calculatedHash === genesis.blockHash,
    "Genesis block hash mismatch");

  assert(calculatedHash === EXPECTED_HASH,
    "Genesis hash differs from frozen network configuration");

  assert(verifyProof(calculatedHash, header.difficulty),
    "Genesis Proof of Work is invalid");

  console.log("\nGENESIS V4 VALIDATION");
  console.log("=====================");
  console.log("Header fields: VALID");
  console.log("Chain ID: VALID");
  console.log("Genesis timestamp: VALID");
  console.log("Genesis parent: VALID");
  console.log("Empty Merkle root: VALID");
  console.log("Miner public key: VALID");
  console.log("Miner address checksum: VALID");
  console.log("Transactions: 0");
  console.log("Canonical header hash: VALID");
  console.log("Frozen genesis hash: VALID");
  console.log("Proof of Work: VALID");
  console.log("\nGENESIS VALIDATION: PASSED\n");

} catch (error) {
  console.error("\nGENESIS VALIDATION: FAILED");
  console.error(error.message);
  process.exitCode = 1;
}
