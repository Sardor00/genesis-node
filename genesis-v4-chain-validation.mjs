import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalizeJCS from "canonicalize";

import { createInitialState, validateState } from "./genesis-v4-state.mjs";
import { validateBlockConsensus } from "./genesis-v4-consensus.mjs";
import { calculateCumulativeWork } from "./genesis-v4-chainwork.mjs";

export const GENESIS_V4_CHAIN_ID = "GENESIS-V4-TESTNET-1";
export const GENESIS_V4_FROZEN_HASH =
  "007c72cdf509189dd6e7000630fa9f7be0571d68041826d8e3b093ddb9d99910";
const GENESIS_TIMESTAMP = 1795046400000;
const GENESIS_MINER = "TGEN4C5BDDFD538954B187465D43352E59ABD109CBA406EA7E0B6";
const EMPTY_ROOT = "5fe492d28bc3941ec4f1f2c9d79d73f3c4f91f762610ada9f8a93ec738663b69";
const HEADER_KEYS = ["version", "chainId", "index", "previousHash", "timestamp", "difficulty", "nonce", "transactionRoot", "miner"].sort();
const verified = new WeakSet();

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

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

function verifyGenesis(genesis) {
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

/**
 * Independently validate a complete candidate branch from the frozen genesis.
 * `blocks` contains non-genesis blocks in ascending order. Peer work claims,
 * cached state and remote metadata are intentionally ignored.
 */
export function validateCandidateChain({ genesis, blocks, maxBlocks = 100_000 }) {
  verifyGenesis(genesis);
  assert(Array.isArray(blocks), "Candidate blocks must be an array");
  assert(Number.isSafeInteger(maxBlocks) && maxBlocks >= 0);
  assert(blocks.length <= maxBlocks, "Candidate chain exceeds configured block limit");

  const chain = [structuredClone(genesis)];
  let state = createInitialState();
  const results = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = structuredClone(blocks[i]);
    const result = validateBlockConsensus({
      block,
      parentBlock: chain.at(-1),
      parentState: state,
      chainHistory: chain
    });
    validateState(result.state);
    chain.push(block);
    state = result.state;
    results.push({ height: result.height, blockHash: result.blockHash, difficulty: result.difficulty });
  }

  const cumulativeWork = calculateCumulativeWork(chain);
  const validated = deepFreeze({
    chain,
    state: structuredClone(state),
    height: chain.length - 1,
    tipHash: chain.at(-1).blockHash,
    cumulativeWork,
    blockResults: results
  });
  verified.add(validated);
  return validated;
}

/** Compare only objects returned by validateCandidateChain. */
export function compareValidatedCandidates(candidate, current) {
  assert(verified.has(candidate), "Candidate has not been independently validated");
  assert(verified.has(current), "Current chain has not been independently validated");
  if (candidate.cumulativeWork > current.cumulativeWork) return 1;
  if (candidate.cumulativeWork < current.cumulativeWork) return -1;
  if (candidate.tipHash < current.tipHash) return 1;
  if (candidate.tipHash > current.tipHash) return -1;
  return 0;
}

export function findCommonAncestorHeight(a, b) {
  assert(verified.has(a) && verified.has(b), "Both chains must be independently validated");
  const limit = Math.min(a.chain.length, b.chain.length);
  let common = -1;
  for (let i = 0; i < limit; i++) {
    if (a.chain[i].blockHash !== b.chain[i].blockHash) break;
    common = i;
  }
  assert(common >= 0, "Validated chains do not share the frozen genesis");
  return common;
}
