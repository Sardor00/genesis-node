import assert from "node:assert/strict";
// Scheduled GENESIS V4 testnet consensus activation.
export const CONSENSUS_ACTIVATION_HEIGHT = 1941;
assert(Number.isSafeInteger(CONSENSUS_ACTIVATION_HEIGHT) &&
  CONSENSUS_ACTIVATION_HEIGHT >= 31 &&
  CONSENSUS_ACTIVATION_HEIGHT % 10 === 1,
  "Activation must be at a difficulty retarget boundary");
