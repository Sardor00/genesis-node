import crypto from "node:crypto";
import assert from "node:assert/strict";

export const MAX_SUPPLY = 2_100_000_000_000_000n;
export const BLOCK_SUBSIDY = 100_000_000n;
export const INITIAL_BLOCK_SUBSIDY = 2_500_000_000n;
export const MONETARY_ACTIVATION_HEIGHT = 20;
export const HALVING_INTERVAL = 420_000;

export function subsidyAtHeight(height) {
  assert(Number.isSafeInteger(height));
  assert(height >= 1);

  if (height < MONETARY_ACTIVATION_HEIGHT) {
    return BLOCK_SUBSIDY;
  }

  const halvings = Math.floor(
    (height - MONETARY_ACTIVATION_HEIGHT)
    / HALVING_INTERVAL
  );

  if (halvings >= 32) return 0n;

  return INITIAL_BLOCK_SUBSIDY >> BigInt(halvings);
}

const sha256 = data =>
  crypto.createHash("sha256").update(data).digest();

export function validateAddress(address) {
  assert(/^TGEN4[A-F0-9]{48}$/.test(address));

  const payload = address.slice(5, 45);
  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();

  assert.equal(address.slice(45), checksum);
  return true;
}

export function createInitialState() {
  return {
    balances: {},
    totalSupply: "0",
    pendingFees: "0"
  };
}

function sumBalances(balances) {
  return Object.values(balances).reduce(
    (total, balance) => total + BigInt(balance),
    0n
  );
}

export function validateState(state) {
  assert(state && typeof state === "object");
  assert(state.balances && typeof state.balances === "object");

  assert(/^(0|[1-9][0-9]*)$/.test(state.totalSupply));
  const pendingFees = state.pendingFees ?? "0";
  assert(/^(0|[1-9][0-9]*)$/.test(pendingFees));

  const supply = BigInt(state.totalSupply);
  assert(supply >= 0n && supply <= MAX_SUPPLY);

  for (const [address, balance] of Object.entries(state.balances)) {
    validateAddress(address);
    assert(/^(0|[1-9][0-9]*)$/.test(balance));
  }

  assert.equal(
    sumBalances(state.balances) + BigInt(pendingFees),
    supply,
    "Balances plus pending fees must equal total supply"
  );

  return true;
}

export function calculateSubsidy(state, height) {
  validateState(state);

  const remaining = MAX_SUPPLY - BigInt(state.totalSupply);

  const scheduled = subsidyAtHeight(height);
  return remaining < scheduled
    ? remaining
    : scheduled;
}

export function applyMinerReward(state, minerAddress, feesUnits, height) {
  validateState(state);
  validateAddress(minerAddress);

  assert(/^(0|[1-9][0-9]*)$/.test(feesUnits));

  const fees = BigInt(feesUnits);
  const pendingFees = BigInt(state.pendingFees ?? "0");

  assert.equal(fees, pendingFees, "Fee accumulator mismatch");

  const oldSupply = BigInt(state.totalSupply);
  const subsidy = calculateSubsidy(state, height);
  const reward = subsidy + fees;

  const next = {
    balances: { ...state.balances },
    nonces: { ...(state.nonces ?? {}) },
    totalSupply: (oldSupply + subsidy).toString(),
    pendingFees: "0"
  };

  const previousBalance = BigInt(
    next.balances[minerAddress] ?? "0"
  );

  next.balances[minerAddress] =
    (previousBalance + reward).toString();

  validateState(next);

  return {
    state: next,
    subsidy: subsidy.toString(),
    fees: fees.toString(),
    minerReward: reward.toString()
  };
}
