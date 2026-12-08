import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalizeJCS from "canonicalize";

export const GENESIS_V4_CHAIN_ID = "GENESIS-V4-TESTNET-1";
export const GENESIS_V4_FROZEN_HASH =
  "007c72cdf509189dd6e7000630fa9f7be0571d68041826d8e3b093ddb9d99910";
const GENESIS_TIMESTAMP = 1795046400000;
const GENESIS_MINER = "TGEN4C5BDDFD538954B187465D43352E59ABD109CBA406EA7E0B6";
const EMPTY_ROOT = "5fe492d28bc3941ec4f1f2c9d79d73f3c4f91f762610ada9f8a93ec738663b69";
const HEADER_KEYS = ["version", "chainId", "index", "previousHash", "timestamp", "difficulty", "nonce", "transactionRoot", "miner"].sort();
function sha256(data) {
  return crypto.createHash("sha256").update(data).digest();
}

function hashHeader(header) {
  const canonical = canonicalizeJCS(header);
  assert.equal(typeof canonical, "string", "Header cannot be canonically serialized");
  return sha256(Buffer.concat([
    Buffer.from("GENESIS-V4-BLOCK", "ascii"), Buffer.from([0]), Buffer.from(canonical, "utf8")
  ])).toString("hex");
}

export function verifyGenesis(genesis) {
  assert(genesis && typeof genesis === "object", "Genesis block is required");
  assert.deepEqual(Object.keys(genesis).sort(), ["blockHash", "header", "transactions"].sort(), "Unexpected genesis block fields");
  assert.deepEqual(Object.keys(genesis.header ?? {}).sort(), HEADER_KEYS, "Unexpected genesis header fields");
  const h = genesis.header;
  assert.equal(h.version, 4);
  assert.equal(h.chainId, GENESIS_V4_CHAIN_ID);
  assert.equal(h.index, 0);
  assert.equal(h.previousHash, "0".repeat(64));
  assert.equal(h.timestamp, GENESIS_TIMESTAMP);
  assert.equal(h.difficulty, 8);
  assert(Number.isSafeInteger(h.nonce) && h.nonce >= 0);
  assert.equal(h.transactionRoot, EMPTY_ROOT);
  assert.equal(h.miner, GENESIS_MINER);
  assert.deepEqual(genesis.transactions, [], "Frozen genesis must have no transactions");
  assert.equal(hashHeader(h), GENESIS_V4_FROZEN_HASH, "Genesis differs from frozen network hash");
  assert.equal(genesis.blockHash, GENESIS_V4_FROZEN_HASH, "Genesis block hash differs from frozen network hash");
  const target = (1n << (256n - BigInt(h.difficulty))) - 1n;
  assert(BigInt("0x" + genesis.blockHash) <= target, "Genesis proof of work is invalid");
}
