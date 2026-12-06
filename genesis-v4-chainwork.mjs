import assert from "node:assert/strict";

import {
  MIN_DIFFICULTY,
  MAX_DIFFICULTY
} from "./genesis-v4-difficulty.mjs";

const HASH_RE = /^[0-9a-f]{64}$/;

/** Exact GENESIS V4 work for one already-validated non-genesis block. */
export function blockWork(difficulty) {
  assert(Number.isInteger(difficulty), "Difficulty must be an integer");
  assert(
    difficulty >= MIN_DIFFICULTY && difficulty <= MAX_DIFFICULTY,
    "Difficulty is outside GENESIS V4 testnet limits"
  );
  return 1n << BigInt(difficulty);
}

/**
 * Calculate work for a complete, independently consensus-validated chain.
 * Genesis contributes zero. This function checks structural continuity but
 * deliberately does not replace validateBlockConsensus / genesis validation.
 */
export function calculateCumulativeWork(validatedChain) {
  assert(
    Array.isArray(validatedChain) && validatedChain.length >= 1,
    "A chain including genesis is required"
  );

  const genesis = validatedChain[0];
  assert.equal(genesis?.header?.index, 0, "First block must be genesis");
  assert(HASH_RE.test(genesis.blockHash), "Invalid genesis block hash");

  let total = 0n;
  let previousHash = genesis.blockHash;

  for (let i = 1; i < validatedChain.length; i++) {
    const block = validatedChain[i];
    assert(block && typeof block === "object", `Missing block at height ${i}`);
    assert.equal(block.header?.index, i, "Chain heights must be contiguous");
    assert.equal(
      block.header?.previousHash,
      previousHash,
      `Chain linkage is invalid at height ${i}`
    );
    assert(HASH_RE.test(block.blockHash), `Invalid block hash at height ${i}`);
    total += blockWork(block.header.difficulty);
    previousHash = block.blockHash;
  }

  return total;
}

/** Returns 1 when candidate wins, -1 when current wins, otherwise 0. */
export function compareValidatedChains(candidate, current) {
  const candidateWork = calculateCumulativeWork(candidate);
  const currentWork = calculateCumulativeWork(current);

  if (candidateWork > currentWork) return 1;
  if (candidateWork < currentWork) return -1;

  // Protocol tie-break: lexicographically smaller lowercase 64-char tip hash.
  const candidateTip = candidate.at(-1).blockHash;
  const currentTip = current.at(-1).blockHash;
  if (candidateTip < currentTip) return 1;
  if (candidateTip > currentTip) return -1;
  return 0;
}

/** Select the preferred member of an array of already-validated full chains. */
export function selectPreferredValidatedChain(chains) {
  assert(Array.isArray(chains) && chains.length > 0, "At least one chain is required");
  let preferred = chains[0];
  calculateCumulativeWork(preferred);

  for (let i = 1; i < chains.length; i++) {
    if (compareValidatedChains(chains[i], preferred) > 0) {
      preferred = chains[i];
    }
  }

  return preferred;
}
