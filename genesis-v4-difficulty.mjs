import assert from "node:assert/strict";

export const GENESIS_DIFFICULTY = 8;
export const TARGET_INTERVAL_MS = 300000;
export const MIN_DIFFICULTY = 4;
export const MAX_DIFFICULTY = 20;
// LAB ONLY. Never deploy this synthetic activation height to live nodes.
import { CONSENSUS_ACTIVATION_HEIGHT } from "./genesis-v4-upgrade-activation.mjs";
export const LAB_ACTIVATION_HEIGHT = CONSENSUS_ACTIVATION_HEIGHT;
const WINDOW_TARGET_MS = 10 * TARGET_INTERVAL_MS;

function expectedForHeight(history, height) {
  const parentDifficulty = history[height - 1].header.difficulty;

  if (height <= 10) {
    return GENESIS_DIFFICULTY;
  }

  if (height % 10 !== 1) {
    return parentDifficulty;
  }

  const earlier = history[height - 11].header.timestamp;
  const later = history[height - 1].header.timestamp;
  const elapsed = later - earlier;

  let next = parentDifficulty;

  const lower = height < LAB_ACTIVATION_HEIGHT ? 75000 : WINDOW_TARGET_MS / 2;
  const upper = height < LAB_ACTIVATION_HEIGHT ? 1200000 : WINDOW_TARGET_MS * 2;

  if (elapsed < lower) {
    next++;
  } else if (elapsed > upper) {
    next--;
  }

  return Math.max(
    MIN_DIFFICULTY,
    Math.min(MAX_DIFFICULTY, next)
  );
}

export function calculateExpectedDifficulty(
  chainHistory,
  candidateHeight
) {
  assert(Array.isArray(chainHistory));
  assert(Number.isSafeInteger(candidateHeight));
  assert(candidateHeight >= 1);

  assert.equal(
    chainHistory.length,
    candidateHeight,
    "Full validated chain history is required"
  );

  assert.equal(chainHistory[0]?.header?.index, 0);
  assert.equal(
    chainHistory[0].header.difficulty,
    GENESIS_DIFFICULTY,
    "Invalid genesis difficulty"
  );

  for (let i = 0; i < chainHistory.length; i++) {
    const header = chainHistory[i]?.header;

    assert(header);
    assert.equal(header.index, i);

    assert(Number.isSafeInteger(header.timestamp));
    assert(header.timestamp >= 0);

    assert(Number.isInteger(header.difficulty));
    assert(
      header.difficulty >= MIN_DIFFICULTY &&
      header.difficulty <= MAX_DIFFICULTY
    );

    if (i > 0) {
      assert(
        header.timestamp > chainHistory[i - 1].header.timestamp,
        "Invalid chain timestamp history"
      );
    }
  }

  // Verify every historical block's difficulty.
  for (let height = 1; height < candidateHeight; height++) {
    const expected = expectedForHeight(
      chainHistory,
      height
    );

    assert.equal(
      chainHistory[height].header.difficulty,
      expected,
      `Invalid historical difficulty at height ${height}`
    );
  }

  return expectedForHeight(chainHistory, candidateHeight);
}
