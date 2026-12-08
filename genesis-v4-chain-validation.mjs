import assert from "node:assert/strict";
import { replayConsensusSequence, extendConsensusSequence } from "./genesis-v4-consensus.mjs";
export { GENESIS_V4_CHAIN_ID, GENESIS_V4_FROZEN_HASH } from "./genesis-v4-genesis-validation.mjs";
const verified = new WeakSet();

/** Full independent replay from frozen genesis using bounded difficulty tracking. */
export function validateCandidateChain({genesis, blocks, maxBlocks = 100_000}) {
  const result = replayConsensusSequence({genesis, blocks, maxBlocks});
  const validated = result;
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

/** Pure, verified-prefix extension. Disk commit and local time policy are separate. */
export function extendValidatedCandidate(parent, block) {
  assert(verified.has(parent), "Unverified candidate parent");
  const {candidate, execution} = extendConsensusSequence(parent, block);
  verified.add(candidate);
  return {candidate, execution};
}
