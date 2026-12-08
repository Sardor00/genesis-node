import {
  parentPort,
  workerData
} from "node:worker_threads";

import assert from "node:assert/strict";

import {
  calculateBlockHash,
  hasValidProof
} from "./genesis-v4-miner.mjs";

assert(parentPort, "Worker thread required");

const {
  header,
  maxNonce = Number.MAX_SAFE_INTEGER
} = workerData;

assert(header && typeof header === "object");

assert(
  Number.isSafeInteger(maxNonce) &&
  maxNonce >= 0,
  "Invalid nonce limit"
);

const candidate = { ...header };
const startedAt = Date.now();

let hashesTried = 0;
let found = false;

for (let nonce = 0; nonce <= maxNonce; nonce++) {
  candidate.nonce = nonce;

  const blockHash = calculateBlockHash(candidate);

  hashesTried++;

  if (hasValidProof(blockHash, candidate.difficulty)) {
    parentPort.postMessage({
      type: "MINED",
      header: { ...candidate },
      blockHash,
      hashesTried,
      elapsedMs: Date.now() - startedAt
    });

    found = true;
    break;
  }
}

if (!found) {
  parentPort.postMessage({
    type: "EXHAUSTED",
    hashesTried,
    elapsedMs: Date.now() - startedAt
  });
}
