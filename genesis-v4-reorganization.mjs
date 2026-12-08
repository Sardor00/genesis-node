import assert from "node:assert/strict";
import { compareValidatedCandidates, findCommonAncestorHeight } from "./genesis-v4-chain-validation.mjs";

/**
 * Commit a fully validated higher-work candidate using generation storage.
 * The active pointer is the single durable commit point. This function does
 * not mutate the live node or mempool; callers must swap in-memory state only
 * after the commit succeeds and revalidate returned orphan transactions.
 */
export function reorganizeToCandidate({
  current,
  candidate,
  storage,
  maxReorgDepth = 100,
  metadata = {},
  orphanRecovery = false,
  recoveryTime = Date.now(),
  futureLimitMs = 120000
}) {
  assert(storage && typeof storage.commitGeneration === "function", "Generation storage is required");
  assert(Number.isSafeInteger(maxReorgDepth) && maxReorgDepth >= 0, "Invalid reorganization depth limit");

  const preference = compareValidatedCandidates(candidate, current);
  if (preference <= 0) {
    return {
      switched: false,
      reason: preference === 0 ? "NOT_PREFERRED" : "LOWER_CUMULATIVE_WORK",
      currentTipHash: current.tipHash,
      candidateTipHash: candidate.tipHash,
      currentWork: current.cumulativeWork,
      candidateWork: candidate.cumulativeWork
    };
  }

  const commonAncestorHeight = findCommonAncestorHeight(current, candidate);
  const detachCount = current.height - commonAncestorHeight;
  const attachCount = candidate.height - commonAncestorHeight;
  assert(detachCount <= maxReorgDepth, "Reorganization exceeds maximum detach depth");
  assert(attachCount <= maxReorgDepth, "Reorganization exceeds maximum attach depth");

  // Local admission policy, not historical consensus. Check only the
  // newly attached branch, after fork preference and depth validation.
  assert(Number.isSafeInteger(recoveryTime) && recoveryTime >= 0,
    "Invalid local clock");
  assert(Number.isSafeInteger(futureLimitMs) && futureLimitMs >= 0,
    "Invalid future-time admission limit");
  const cutoff = recoveryTime + futureLimitMs;
  assert(Number.isSafeInteger(cutoff), "Invalid admission cutoff");
  // Consensus requires timestamps to increase strictly along the branch.
  // Thus the validated candidate tip is the maximum attached timestamp.
  if (attachCount > 0 && candidate.chain.at(-1).header.timestamp > cutoff) {
    return {
      switched: false,
      deferred: true,
      reason: "FUTURE_BRANCH",
      eligibleAt: candidate.chain.at(-1).header.timestamp - futureLimitMs,
      commonAncestorHeight,
      currentTipHash: current.tipHash,
      candidateTipHash: candidate.tipHash
    };
  }

  const orphanedTransactions = [];
  for (let height = commonAncestorHeight + 1; height <= current.height; height++) {
    const block = current.chain[height];
    for (const transaction of block.transactions ?? []) {
      orphanedTransactions.push(structuredClone(transaction));
    }
  }

  assert.equal(
    typeof orphanRecovery,
    "boolean",
    "Invalid orphan recovery configuration"
  );

  assert(
    !Object.hasOwn(metadata, "orphanRecovery"),
    "Reserved orphan recovery metadata"
  );

  let recoveryRecord = null;

  if (orphanRecovery && orphanedTransactions.length > 0) {
    assert(
      Number.isSafeInteger(recoveryTime) &&
      recoveryTime >= 0,
      "Invalid orphan recovery timestamp"
    );

    recoveryRecord = {
      version: 1,
      chainId: "GENESIS-V4-TESTNET-1",
      previousTipHash: current.tipHash,
      winningTipHash: candidate.tipHash,
      commonAncestorHeight,
      createdAt: recoveryTime,
      transactions: orphanedTransactions
    };
  }

  const commit = storage.commitGeneration({
    blocks: candidate.chain,
    state: candidate.state,
    metadata: {
      chainId: "GENESIS-V4-TESTNET-1",
      ...metadata,
      ...(recoveryRecord
        ? { orphanRecovery: recoveryRecord }
        : {})
    },
    cumulativeWork: candidate.cumulativeWork
  });

  return {
    switched: true,
    commonAncestorHeight,
    detachCount,
    attachCount,
    previousTipHash: current.tipHash,
    newTipHash: candidate.tipHash,
    cumulativeWork: candidate.cumulativeWork,
    generationId: commit.generationId,
    orphanedTransactions
  };
}
