import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  verifyTransaction,
  transactionId
} from "./genesis-v4-transaction.mjs";

import {
  applyTransactions
} from "./genesis-v4-executor.mjs";

import {
  applyMinerReward
} from "./genesis-v4-state.mjs";

const sha256 = data =>
  crypto.createHash("sha256").update(data).digest();

export function calculateTransactionRoot(ids) {
  assert(Array.isArray(ids), "Transaction IDs must be an array");

  if (ids.length === 0) {
    return sha256(
      Buffer.from("GENESIS-V4-EMPTY-MERKLE", "utf8")
    ).toString("hex");
  }

  let level = ids.map(id => {
    assert(/^[0-9a-f]{64}$/.test(id), "Invalid transaction ID");

    return sha256(Buffer.concat([
      Buffer.from([0]),
      Buffer.from(id, "hex")
    ]));
  });

  while (level.length > 1) {
    const next = [];

    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = level[i + 1] ?? left;

      next.push(sha256(Buffer.concat([
        Buffer.from([1]),
        left,
        right
      ])));
    }

    level = next;
  }

  return level[0].toString("hex");
}

// Deterministic execution used by miners and validators.
export function validateBlockTransactions(block, parentState) {
  assert(block && typeof block === "object");
  assert(block.header && typeof block.header === "object");
  assert(Array.isArray(block.transactions));

  assert(
    /^(0|[1-9][0-9]*)$/.test(parentState.pendingFees ?? "0"),
    "Invalid parent pending fees"
  );

  assert.equal(
    parentState.pendingFees ?? "0",
    "0",
    "Parent state must have no unclaimed fees"
  );

  const ids = [];
  const seen = new Set();

  for (const tx of block.transactions) {
    verifyTransaction(tx);

    const id = transactionId(tx);

    assert(!seen.has(id), "Duplicate transaction in block");

    seen.add(id);
    ids.push(id);
  }

  const calculatedRoot = calculateTransactionRoot(ids);

  assert.equal(
    block.header.transactionRoot,
    calculatedRoot,
    "Block transaction Merkle root mismatch"
  );

  const execution = applyTransactions(
    parentState,
    block.transactions
  );

  const reward = applyMinerReward(
    execution.state,
    block.header.miner,
    execution.feesCollected,
    block.header.index
  );

  return {
    state: reward.state,
    transactionIds: ids,
    transactionRoot: calculatedRoot,
    transactionsProcessed: execution.transactionsProcessed,
    feesCollected: execution.feesCollected,
    subsidy: reward.subsidy,
    minerReward: reward.minerReward
  };
}
