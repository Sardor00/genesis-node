import { verifyGenesis } from "./genesis-v4-genesis-validation.mjs";
import { createDifficultyTracker } from "./incremental-difficulty.mjs";
import { createInitialState, validateState } from "./genesis-v4-state.mjs";
import { blockWork } from "./genesis-v4-chainwork.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalizeJCS from "canonicalize";

import {
  validateBlockTransactions
} from "./genesis-v4-block-transactions.mjs";

import {
  calculateExpectedDifficulty
} from "./genesis-v4-difficulty.mjs";

import {
  requiresStateRoot,
  calculateStateRoot
} from "./genesis-v4-state-root.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
// LAB ONLY: synthetic activation, never install in production.
import { CONSENSUS_ACTIVATION_HEIGHT } from "./genesis-v4-upgrade-activation.mjs";
export const LAB_BLOCK_RULES_HEIGHT = CONSENSUS_ACTIVATION_HEIGHT;
export const MAX_BLOCK_TRANSACTIONS = 1000;
// LAB ONLY: canonical UTF-8 bytes of the full block, excluding RPC wrapper.
export const MAX_BLOCK_BYTES = 1024 * 1024;

export function assertBlockResourceLimits(block, height) {
  if (height < LAB_BLOCK_RULES_HEIGHT) return;
  assert(!Array.isArray(block), "Invalid block object");
  assert.deepEqual(Object.keys(block).sort(),
    ["blockHash", "header", "transactions"],
    "Unexpected or missing block fields");
  assert(Array.isArray(block.transactions));
  assert(block.transactions.length <= MAX_BLOCK_TRANSACTIONS,
    "Block exceeds maximum of 1000 transactions");
  const encoded = canonicalizeJCS(block);
  assert.equal(typeof encoded, "string", "JCS serialization failed");
  assert(Buffer.byteLength(encoded, "utf8") <= MAX_BLOCK_BYTES,
    "Block exceeds canonical byte limit of 1048576");
}

const HEADER_FIELDS = [
  "version",
  "chainId",
  "index",
  "previousHash",
  "timestamp",
  "difficulty",
  "nonce",
  "transactionRoot",
  "miner"
];

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest();
}

function blockHash(header) {
  const canonical = canonicalizeJCS(header);

  assert.equal(typeof canonical, "string");

  return sha256(Buffer.concat([
    Buffer.from("GENESIS-V4-BLOCK", "ascii"),
    Buffer.from([0]),
    Buffer.from(canonical, "utf8")
  ])).toString("hex");
}

function verifyProof(hash, difficulty) {
  const target =
    (1n << (256n - BigInt(difficulty))) - 1n;

  return BigInt("0x" + hash) <= target;
}

function validateAddress(address) {
  assert.match(address, /^TGEN4[A-F0-9]{48}$/);

  const payload = address.slice(5, 45);

  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();

  assert.equal(address.slice(45), checksum);
}

export function calculateMedianTimePast(timestamps) {
  assert(Array.isArray(timestamps));
  assert(timestamps.length >= 1);
  assert(timestamps.length <= 11);

  for (const timestamp of timestamps) {
    assert(Number.isSafeInteger(timestamp));
    assert(timestamp >= 0);
  }

  for (let i = 1; i < timestamps.length; i++) {
    assert(
      timestamps[i] > timestamps[i - 1],
      "Timestamp history must be strictly increasing"
    );
  }

  const sorted = [...timestamps].sort((a, b) => a - b);

  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/*
 * chainHistory must contain the complete validated chain:
 * genesis through the parent block.
 *
 * Difficulty is calculated internally from protocol rules.
 */
function validateBlockConsensusInternal({
  block,
  parentBlock,
  parentState,
  chainHistory
}, difficultyForHeight) {
  assert(block && typeof block === "object");
  assert(parentBlock && typeof parentBlock === "object");
  assert(parentState && typeof parentState === "object");

  assert(Array.isArray(chainHistory));

  const header = block.header;
  const parentHeader = parentBlock.header;

  assert(header && typeof header === "object");
  assert(parentHeader && typeof parentHeader === "object");

  assert(Number.isSafeInteger(header.index));
  assert.equal(
    chainHistory.length,
    header.index,
    "Complete chain history is required"
  );

  const historyParent = chainHistory.at(-1);

  assert(historyParent && typeof historyParent === "object");

  assert.equal(
    historyParent.blockHash,
    parentBlock.blockHash,
    "Chain history does not end with the supplied parent"
  );

  assert.deepEqual(
    historyParent.header,
    parentHeader,
    "Parent header does not match chain history"
  );

  assert(Array.isArray(block.transactions));

  assertBlockResourceLimits(block, header.index);

  assert.deepEqual(
    Object.keys(header).sort(),
    (requiresStateRoot(header.index)
      ? [...HEADER_FIELDS, "stateRoot"]
      : [...HEADER_FIELDS]).sort(),
    "Invalid block header fields"
  );

  assert.equal(header.version, 4);
  assert.equal(header.chainId, CHAIN_ID);

  assert.equal(header.index, parentHeader.index + 1);

  assert.match(header.previousHash, /^[0-9a-f]{64}$/);
  assert.match(block.blockHash, /^[0-9a-f]{64}$/);

  const parentCalculatedHash = blockHash(parentHeader);

  assert.equal(
    parentBlock.blockHash,
    parentCalculatedHash,
    "Parent block hash is invalid"
  );

  assert.equal(
    header.previousHash,
    parentBlock.blockHash,
    "Parent linkage is invalid"
  );

  assert(Number.isSafeInteger(header.timestamp));
  assert(header.timestamp >= 0);
  assert(header.timestamp > parentHeader.timestamp);

  const recentTimestamps = chainHistory
    .slice(-11)
    .map(item => item.header.timestamp);

  const mtp = calculateMedianTimePast(recentTimestamps);

  assert(
    header.timestamp > mtp,
    "Block timestamp must exceed median time past"
  );

  const expectedDifficulty = difficultyForHeight(
    chainHistory,
    header.index
  );

  assert.equal(
    header.difficulty,
    expectedDifficulty,
    "Block difficulty does not match protocol rules"
  );

  assert(Number.isSafeInteger(header.nonce));
  assert(header.nonce >= 0);

  assert.match(header.transactionRoot, /^[0-9a-f]{64}$/);

  validateAddress(header.miner);

  if (requiresStateRoot(header.index)) {
    assert.match(header.stateRoot, /^[0-9a-f]{64}$/);
  }

  const calculatedHash = blockHash(header);

  assert.equal(
    block.blockHash,
    calculatedHash,
    "Block hash does not match header"
  );

  assert(
    verifyProof(calculatedHash, header.difficulty),
    "Proof of Work is invalid"
  );

  const execution = validateBlockTransactions(
    block,
    parentState
  );

  if (requiresStateRoot(header.index)) {
    assert.equal(
      header.stateRoot,
      calculateStateRoot(execution.state),
      "Block state root mismatch"
    );
  }

  return {
    valid: true,
    height: header.index,
    blockHash: calculatedHash,
    medianTimePast: mtp,
    difficulty: header.difficulty,
    ...execution
  };
}

// Public one-block validation retains the original strict history checks.
export function validateBlockConsensus(input) {
  return validateBlockConsensusInternal(input, calculateExpectedDifficulty);
}

// Sequential replay is rooted in frozen genesis. No external state, work,
// difficulty or trusted prefix is accepted. The tracker is private to this run.
const replayContexts = new WeakMap();
function freezeOwned(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeOwned(child);
    Object.freeze(value);
  }
  return value;
}
function sealReplay(result, tracker, maxBlocks) {
  freezeOwned(result);
  replayContexts.set(result, {tracker, maxBlocks});
  return result;
}
export function replayConsensusSequence({genesis, blocks, maxBlocks = 100_000}) {
  verifyGenesis(genesis);
  assert(Array.isArray(blocks), "Candidate blocks must be an array");
  assert(Number.isSafeInteger(maxBlocks) && maxBlocks >= 0);
  assert(blocks.length <= maxBlocks, "Candidate chain exceeds configured block limit");
  const chain = [structuredClone(genesis)];
  const tracker = createDifficultyTracker();
  tracker.append(chain[0].header);
  let state = createInitialState();
  let cumulativeWork = 0n;
  const blockResults = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = structuredClone(blocks[i]);
    const result = validateBlockConsensusInternal({
      block, parentBlock: chain.at(-1), parentState: state, chainHistory: chain
    }, (_history, height) => {
      assert.equal(height, tracker.height + 1);
      return tracker.expected();
    });
    validateState(result.state);
    tracker.append(block.header);
    cumulativeWork += blockWork(result.difficulty);
    chain.push(block);
    state = result.state;
    blockResults.push({height: result.height, blockHash: result.blockHash, difficulty: result.difficulty});
  }
  return sealReplay({chain, state, height: chain.length - 1, tipHash: chain.at(-1).blockHash, cumulativeWork, blockResults}, tracker, maxBlocks);
}

// Only an in-process replay result issued by this module can be extended.
// This is a pure candidate operation: it neither writes disk nor changes parent.
export function extendConsensusSequence(parent, inputBlock) {
  const context = replayContexts.get(parent);
  assert(context, "Unverified replay parent");
  assert(parent.height < context.maxBlocks, "Candidate chain exceeds configured block limit");
  const block = structuredClone(inputBlock);
  const tracker = context.tracker.fork();
  const execution = validateBlockConsensusInternal({
    block, parentBlock: parent.chain.at(-1), parentState: parent.state,
    chainHistory: parent.chain
  }, (_history, height) => {
    assert.equal(height, tracker.height + 1);
    return tracker.expected();
  });
  validateState(execution.state);
  tracker.append(block.header);
  freezeOwned(block);
  const summary = freezeOwned({height: execution.height, blockHash: execution.blockHash, difficulty: execution.difficulty});
  // Array copies remain linear; existing block objects are immutable and shared.
  const chain = Object.freeze([...parent.chain, block]);
  const blockResults = Object.freeze([...parent.blockResults, summary]);
  const candidate = sealReplay({chain, blockResults, state: execution.state,
    height: execution.height, tipHash: execution.blockHash,
    cumulativeWork: parent.cumulativeWork + blockWork(execution.difficulty)}, tracker, context.maxBlocks);
  return {candidate, execution: {...execution, state: candidate.state}};
}
