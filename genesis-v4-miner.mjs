import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalizeJCS from "canonicalize";
import { calculateExpectedDifficulty } from "./genesis-v4-difficulty.mjs";
import { calculateMedianTimePast, assertBlockResourceLimits } from "./genesis-v4-consensus.mjs";
import { calculateTransactionRoot } from "./genesis-v4-block-transactions.mjs";
import { transactionId } from "./genesis-v4-transaction.mjs";
import { validateAddress } from "./genesis-v4-state.mjs";

import {
  requiresStateRoot,
  calculateStateRoot
} from "./genesis-v4-state-root.mjs";

import {
  validateBlockTransactions
} from "./genesis-v4-block-transactions.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest();
}

export function calculateBlockHash(header) {
  const canonical = canonicalizeJCS(header);
  assert.equal(typeof canonical, "string", "Block header cannot be canonicalized");
  return sha256(Buffer.concat([
    Buffer.from("GENESIS-V4-BLOCK", "ascii"),
    Buffer.from([0]),
    Buffer.from(canonical, "utf8")
  ])).toString("hex");
}

export function hasValidProof(blockHash, difficulty) {
  assert.match(blockHash, /^[0-9a-f]{64}$/);
  assert(Number.isSafeInteger(difficulty) && difficulty >= 4 && difficulty <= 20);
  return BigInt("0x" + blockHash) <=
    ((1n << (256n - BigInt(difficulty))) - 1n);
}

/**
 * Select executable transactions from the node's mempool, build a consensus-
 * valid candidate header, mine its proof of work, and commit through appendBlock.
 * This synchronous CPU miner is intended for controlled testnet use.
 */
export function mineNextBlock(node, {
  miner,
  maxTransactions = 1000,
  maxNonce = Number.MAX_SAFE_INTEGER,
  timestamp,
  onMined
} = {}) {
  assert(node && typeof node.getStatus === "function", "Initialized GENESIS node is required");
  assert.equal(typeof miner, "string");
  validateAddress(miner);
  assert(Number.isSafeInteger(maxTransactions) && maxTransactions >= 0 && maxTransactions <= 1000);
  assert(Number.isSafeInteger(maxNonce) && maxNonce >= 0);
  assert(timestamp === undefined || (Number.isSafeInteger(timestamp) && timestamp >= 0));
  assert(onMined === undefined || typeof onMined === "function");

  const status = node.getStatus();
  const parent = node.chainHistory.at(-1);
  assert(parent && parent.blockHash === status.lastBlockHash, "Node tip/status mismatch");

  const height = parent.header.index + 1;
  const localNow = node.now();
  assert(Number.isSafeInteger(localNow) && localNow >= 0, "Invalid node clock");

  const recentTimestamps = node.chainHistory.slice(-11).map(block => block.header.timestamp);
  const medianTimePast = calculateMedianTimePast(recentTimestamps);
  const blockTimestamp = timestamp ?? Math.max(localNow, parent.header.timestamp + 1, medianTimePast + 1);
  assert(blockTimestamp > parent.header.timestamp, "Candidate timestamp must exceed parent timestamp");
  assert(blockTimestamp > medianTimePast, "Candidate timestamp must exceed median time past");
  assert(blockTimestamp <= localNow + node.futureLimitMs,
    "Candidate timestamp exceeds local future-time admission limit");

  const difficulty = calculateExpectedDifficulty(node.chainHistory, height);
  const transactions = node.getMiningTransactions({ maxTransactions });
  const transactionIds = transactions.map(transactionId);
  const transactionRoot = calculateTransactionRoot(transactionIds);

  const header = {
    version: 4,
    chainId: CHAIN_ID,
    index: height,
    previousHash: parent.blockHash,
    timestamp: blockTimestamp,
    difficulty,
    nonce: 0,
    transactionRoot,
    miner
  };

  if (requiresStateRoot(height)) {
    const execution = validateBlockTransactions(
      { header, transactions },
      node.state
    );

    header.stateRoot = calculateStateRoot(execution.state);
  }

  // Reserve the maximum possible decimal nonce width before mining.
  assertBlockResourceLimits({ header: { ...header, nonce: maxNonce },
    blockHash: "0".repeat(64), transactions }, height);

  let blockHash;
  let hashesTried = 0;
  const startedAt = Date.now();

  for (let nonce = 0; nonce <= maxNonce; nonce++) {
    header.nonce = nonce;
    blockHash = calculateBlockHash(header);
    hashesTried++;
    if (hasValidProof(blockHash, difficulty)) break;
    blockHash = undefined;
  }

  assert(blockHash, `No valid proof found within nonce limit ${maxNonce}`);

  const block = {
    header: { ...header },
    blockHash,
    transactions
  };

  // appendBlock performs full consensus validation and durable commit. The
  // mempool changes only after the node confirms that the block was committed.
  const commit = node.appendBlock(block);
  assert.equal(commit.committed, true, "Mined block was not committed");
  const result = {
    block,
    commit,
    hashesTried,
    elapsedMs: Date.now() - startedAt,
    transactionsMined: transactions.length
  };
  onMined?.(result);
  return result;
}
