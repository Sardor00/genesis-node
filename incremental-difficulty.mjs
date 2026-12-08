import assert from 'node:assert/strict';
import { GENESIS_DIFFICULTY, TARGET_INTERVAL_MS, MIN_DIFFICULTY, MAX_DIFFICULTY } from './genesis-v4-difficulty.mjs';
import { CONSENSUS_ACTIVATION_HEIGHT } from './genesis-v4-upgrade-activation.mjs';

// Header-difficulty rules only; never substitutes for full block consensus.
// Owns its history; callers cannot inject a trusted prefix or modify retained headers.
export function createDifficultyTracker() {
  return makeTracker(-1, []);
}

function makeTracker(initialHeight, initialRecent) {
  let height = initialHeight;
  const recent = initialRecent.map(h => ({...h}));
  function expected() {
    const next = height + 1;
    if (next <= 10) return GENESIS_DIFFICULTY;
    const parent = recent.at(-1);
    if (next % 10 !== 1) return parent.difficulty;
    const elapsed = parent.timestamp - recent[0].timestamp;
    const target = 10 * TARGET_INTERVAL_MS;
    const lower = next < CONSENSUS_ACTIVATION_HEIGHT ? 75000 : target / 2;
    const upper = next < CONSENSUS_ACTIVATION_HEIGHT ? 1200000 : target * 2;
    return Math.max(MIN_DIFFICULTY, Math.min(MAX_DIFFICULTY,
      parent.difficulty + (elapsed < lower ? 1 : elapsed > upper ? -1 : 0)));
  }
  function append(header) {
    assert(header && typeof header === 'object');
    const { index, timestamp, difficulty } = header;
    assert.equal(index, height + 1, 'Noncontiguous height');
    assert(Number.isSafeInteger(timestamp) && timestamp >= 0, 'Invalid timestamp');
    if (height >= 0) assert(timestamp > recent.at(-1).timestamp, 'Nonincreasing timestamp');
    assert.equal(difficulty, expected(), 'Incorrect difficulty');
    recent.push({ timestamp, difficulty });
    if (recent.length > 11) recent.shift();
    height = index;
  }
  return Object.freeze({ append, expected, fork: () => makeTracker(height, recent), get height() { return height; },
    get retainedHeaders() { return recent.length; } });
}
