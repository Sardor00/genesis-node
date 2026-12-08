import assert from "node:assert/strict";
import crypto from "node:crypto";
import canonicalize from "canonicalize";

import {
  readIndependentJSON,
  verifyIndependentChain
} from "./genesis-v4-independent-verifier.mjs";

const filename = process.argv[2];

assert.ok(filename, "Checkpoint filename required");

const checkpoint = readIndependentJSON(filename);

assert.equal(
  checkpoint.chainId,
  "GENESIS-V4-TESTNET-1"
);

const result = verifyIndependentChain(
  checkpoint.blocks
);

const stateHash = crypto.createHash("sha256")
  .update(canonicalize(result.state))
  .digest("hex");

assert.equal(result.height, checkpoint.height);
assert.equal(result.tipHash, checkpoint.tipHash);

assert.equal(
  result.state.totalSupply,
  checkpoint.totalSupplyUnits
);

assert.equal(
  result.cumulativeWork.toString(),
  checkpoint.cumulativeWork
);

assert.equal(
  canonicalize(result.state),
  canonicalize(checkpoint.state)
);

assert.equal(stateHash, checkpoint.stateHash);

console.log("===== INDEPENDENT CHECKPOINT REPORT =====");

console.log("CHAIN:", checkpoint.chainId);
console.log("HEIGHT:", result.height);
console.log("BLOCKS:", result.blockCount);
console.log("TIP:", result.tipHash);
console.log("SUPPLY:", result.state.totalSupply);
console.log("WORK:", result.cumulativeWork.toString());
console.log("STATE HASH:", stateHash);

console.log("PASS: Independent consensus replay");
console.log("PASS: Monetary integrity");
console.log("PASS: Exact account state");

console.log("INDEPENDENT CHECKPOINT VERIFIED");
