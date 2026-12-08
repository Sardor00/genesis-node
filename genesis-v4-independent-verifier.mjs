import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { parseTree } from "jsonc-parser";
import canonicalizeJCS from "canonicalize";

import { CONSENSUS_ACTIVATION_HEIGHT } from "./genesis-v4-upgrade-activation.mjs";

const CHAIN = "GENESIS-V4-TESTNET-1";

const INDEPENDENT_STATE_ROOT_HEIGHT = 21;

export function independentStateRoot(state) {
  return hex(Buffer.concat([
    Buffer.from("GENESIS-V4-STATE-ROOT", "ascii"),
    Buffer.from([0]),
    Buffer.from(jcs(state), "utf8")
  ]));
}
const MAX_SUPPLY = 2_100_000_000_000_000n;
const LEGACY_SUBSIDY = 100_000_000n;
const ACTIVATION_HEIGHT = 20;
const INITIAL_SUBSIDY = 2_500_000_000n;
const HALVING_INTERVAL = 420_000;

export function independentSubsidy(height, issuedSupply) {
  assert(Number.isSafeInteger(height) && height >= 1);

  assert.equal(typeof issuedSupply, "bigint");

  assert(issuedSupply >= 0n && issuedSupply <= MAX_SUPPLY);

  let reward;

  if (height < ACTIVATION_HEIGHT) {
    reward = LEGACY_SUBSIDY;
  } else {
    const periods = Math.floor(
      (height - ACTIVATION_HEIGHT) / HALVING_INTERVAL
    );

    reward = INITIAL_SUBSIDY;

    for (let i = 0; i < periods && reward > 0n; i++) {
      reward /= 2n;
    }
  }

  const remaining = MAX_SUPPLY - issuedSupply;

  return reward > remaining ? remaining : reward;
}
const GENESIS_TIME = 1795046400000;
const GENESIS_MINER = "TGEN4C5BDDFD538954B187465D43352E59ABD109CBA406EA7E0B6";
const GENESIS_HASH = "007c72cdf509189dd6e7000630fa9f7be0571d68041826d8e3b093ddb9d99910";
const EMPTY_ROOT = "GENESIS-V4-EMPTY-MERKLE";

const HEADER_FIELDS = [
  "version", "chainId", "index", "previousHash",
  "timestamp", "difficulty", "nonce", "transactionRoot", "miner"
];

const TX_FIELDS = [
  "version", "chainId", "sender", "senderPublicKey",
  "recipient", "amountUnits", "feeUnits", "nonce",
  "timestamp", "signature"
];

const sha256 = data =>
  crypto.createHash("sha256").update(data).digest();

const hex = data => sha256(data).toString("hex");

function strictJSON(source) {
  const errors = [];
  const root = parseTree(source, errors, {
    disallowComments: true,
    allowTrailingComma: false,
    allowEmptyContent: false
  });

  assert(root && errors.length === 0, "Invalid JSON");

  function inspect(node) {
    if (node.type === "object") {
      const seen = new Set();
      for (const property of node.children ?? []) {
        const [key, value] = property.children ?? [];
        assert(key?.type === "string", "Invalid JSON key");
        assert(!seen.has(key.value), "Duplicate JSON key");
        seen.add(key.value);
        inspect(value);
      }
    }
    if (node.type === "array") {
      for (const child of node.children ?? []) inspect(child);
    }
  }

  inspect(root);
  return JSON.parse(source);
}

function readJSON(file) {
  return strictJSON(fs.readFileSync(file, "utf8"));
}

function jcs(value) {
  const result = canonicalizeJCS(value);
  assert.equal(typeof result, "string", "JCS serialization failed");
  return result;
}

function exactFields(object, fields, label) {
  assert(object && typeof object === "object" && !Array.isArray(object),
    `${label}: invalid object`);
  assert.deepEqual(
    Object.keys(object).sort(),
    [...fields].sort(),
    `${label}: unexpected or missing fields`
  );
}

function addressValid(address) {
  assert.match(address, /^TGEN4[A-F0-9]{48}$/, "Invalid address");
  const payload = address.slice(5, 45);
  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();
  assert.equal(address.slice(45), checksum, "Invalid address checksum");
}

function deriveAddress(publicKeyHex) {
  const payload = sha256(Buffer.from(publicKeyHex, "hex"))
    .subarray(0, 20).toString("hex").toUpperCase();
  const checksum = sha256(
    Buffer.from("TGEN4" + payload, "ascii")
  ).subarray(0, 4).toString("hex").toUpperCase();
  return "TGEN4" + payload + checksum;
}

function blockHash(header) {
  return hex(Buffer.concat([
    Buffer.from("GENESIS-V4-BLOCK", "ascii"),
    Buffer.from([0]),
    Buffer.from(jcs(header), "utf8")
  ]));
}

function verifyPoW(hash, difficulty) {
  assert(Number.isInteger(difficulty) && difficulty >= 4 && difficulty <= 20);
  const target = (1n << (256n - BigInt(difficulty))) - 1n;
  return BigInt("0x" + hash) <= target;
}

export function calculateIndependentMedianTimePast(history) {
  const timestamps = history.slice(-11).map(b => b.header.timestamp);
  const sorted = [...timestamps].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function expectedDifficulty(history, height) {
  const parentDifficulty = history[height - 1].header.difficulty;

  if (height <= 10) return 8;
  if (height % 10 !== 1) return parentDifficulty;

  const elapsed =
    history[height - 1].header.timestamp -
    history[height - 11].header.timestamp;

  let next = parentDifficulty;
  // LAB ONLY. Independently specified constants; do not import production rule.
  const lower = height < CONSENSUS_ACTIVATION_HEIGHT ? 75000 : 1500000;
  const upper = height < CONSENSUS_ACTIVATION_HEIGHT ? 1200000 : 6000000;
  if (elapsed < lower) next++;
  else if (elapsed > upper) next--;

  return Math.max(4, Math.min(20, next));
}

function transactionId(tx) {
  return hex(Buffer.concat([
    Buffer.from("GENESIS-V4-TX-ID", "ascii"),
    Buffer.from([0]),
    Buffer.from(jcs(tx), "utf8")
  ]));
}

function verifyTransaction(tx) {
  exactFields(tx, TX_FIELDS, "Transaction");

  assert.equal(tx.version, 4);
  assert.equal(tx.chainId, CHAIN);

  addressValid(tx.sender);
  addressValid(tx.recipient);

  assert.match(tx.senderPublicKey, /^[A-F0-9]{64}$/);
  assert.equal(deriveAddress(tx.senderPublicKey), tx.sender);

  assert.match(tx.signature, /^[0-9a-f]{128}$/);
  assert.match(tx.amountUnits, /^[1-9][0-9]*$/);
  assert.match(tx.feeUnits, /^(0|[1-9][0-9]*)$/);

  assert(Number.isSafeInteger(tx.nonce) && tx.nonce > 0);
  assert(Number.isSafeInteger(tx.timestamp) && tx.timestamp >= 0);

  assert(Buffer.byteLength(jcs(tx), "utf8") <= 4096,
    "Transaction exceeds 4096 bytes");

  const { signature, ...unsigned } = tx;

  const payload = Buffer.concat([
    Buffer.from("GENESIS-V4-TX-SIGN", "ascii"),
    Buffer.from([0]),
    Buffer.from(jcs(unsigned), "utf8")
  ]);

  const publicKey = crypto.createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(tx.senderPublicKey, "hex")
    ]),
    format: "der",
    type: "spki"
  });

  assert(crypto.verify(
    null, payload, publicKey, Buffer.from(signature, "hex")
  ), "Invalid Ed25519 signature");

  return transactionId(tx);
}

function merkleRoot(ids) {
  if (ids.length === 0) {
    return hex(Buffer.from(EMPTY_ROOT, "utf8"));
  }

  let level = ids.map(id => {
    assert.match(id, /^[0-9a-f]{64}$/);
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
        Buffer.from([1]), left, right
      ])));
    }
    level = next;
  }

  return level[0].toString("hex");
}

function validateState(state) {
  let sum = 0n;

  for (const [address, balance] of Object.entries(state.balances)) {
    addressValid(address);
    assert.match(balance, /^(0|[1-9][0-9]*)$/);
    sum += BigInt(balance);
  }

  const supply = BigInt(state.totalSupply);
  const fees = BigInt(state.pendingFees);

  assert(supply >= 0n && supply <= MAX_SUPPLY);
  assert.equal(sum + fees, supply, "Ledger supply invariant failed");
}

function executeTransactions(state, transactions, miner, height) {
  assert.equal(state.pendingFees, "0", "Unclaimed parent fees");

  const next = {
    balances: { ...state.balances },
    nonces: { ...state.nonces },
    totalSupply: state.totalSupply,
    pendingFees: "0"
  };

  let fees = 0n;
  const ids = [];
  const seen = new Set();

  for (const tx of transactions) {
    const id = verifyTransaction(tx);
    assert(!seen.has(id), "Duplicate transaction");
    seen.add(id);
    ids.push(id);

    const amount = BigInt(tx.amountUnits);
    const fee = BigInt(tx.feeUnits);

    assert(amount <= MAX_SUPPLY && fee <= MAX_SUPPLY);

    const previousNonce = next.nonces[tx.sender] ?? 0;
    assert(previousNonce < Number.MAX_SAFE_INTEGER);
    assert.equal(tx.nonce, previousNonce + 1, "Invalid transaction nonce");

    const senderBalance = BigInt(next.balances[tx.sender] ?? "0");
    assert(senderBalance >= amount + fee, "Insufficient balance");

    next.balances[tx.sender] = (senderBalance - amount - fee).toString();

    const recipientBalance = BigInt(next.balances[tx.recipient] ?? "0");
    next.balances[tx.recipient] = (recipientBalance + amount).toString();

    next.nonces[tx.sender] = tx.nonce;
    fees += fee;

    assert(fees <= MAX_SUPPLY);
  }

  assert.equal(merkleRoot(ids), state.currentRoot ?? merkleRoot(ids));

  next.pendingFees = fees.toString();
  validateState(next);

  const oldSupply = BigInt(next.totalSupply);
  const subsidy = independentSubsidy(height, oldSupply);

  const reward = subsidy + fees;
  next.totalSupply = (oldSupply + subsidy).toString();
  next.pendingFees = "0";

  next.balances[miner] =
    (BigInt(next.balances[miner] ?? "0") + reward).toString();

  validateState(next);

  return {
    state: next,
    fees: fees.toString(),
    subsidy: subsidy.toString(),
    reward: reward.toString(),
    transactionCount: transactions.length
  };
}

function validateGenesis(genesis) {
  exactFields(genesis, ["header", "blockHash", "transactions"], "Genesis");
  exactFields(genesis.header, HEADER_FIELDS, "Genesis header");

  assert.deepEqual(genesis.transactions, []);
  assert.equal(genesis.header.version, 4);
  assert.equal(genesis.header.chainId, CHAIN);
  assert.equal(genesis.header.index, 0);
  assert.equal(genesis.header.timestamp, GENESIS_TIME);
  assert.equal(genesis.header.difficulty, 8);
  assert.equal(genesis.header.miner, GENESIS_MINER);
  assert.equal(genesis.header.nonce, 292);
  assert.equal(genesis.blockHash, GENESIS_HASH);

  assert.equal(
    genesis.header.previousHash,
    "0".repeat(64)
  );

  assert.equal(
    genesis.header.transactionRoot,
    merkleRoot([])
  );

  addressValid(genesis.header.miner);

  const calculated = blockHash(genesis.header);
  assert.equal(calculated, GENESIS_HASH, "Genesis hash mismatch");
  assert(verifyPoW(calculated, 8), "Genesis Proof of Work invalid");
}

function validateBlock(block, parent, history, state, height) {
  exactFields(block, ["header", "blockHash", "transactions"], `Block ${height}`);
  const h = block.header;

  exactFields(
    h,
    height >= INDEPENDENT_STATE_ROOT_HEIGHT
      ? [...HEADER_FIELDS, "stateRoot"]
      : HEADER_FIELDS,
    "Block header"
  );

  assert(Array.isArray(block.transactions));
  assert(block.transactions.length <= 1000,
    "Block exceeds maximum of 1000 transactions");
  // Independently implemented; synthetic activation for this lab only.
  if (height >= CONSENSUS_ACTIVATION_HEIGHT) {
    assert(Buffer.byteLength(jcs(block), "utf8") <= 1048576,
      "Block exceeds canonical byte limit of 1048576");
  }

  assert.equal(h.version, 4);
  assert.equal(h.chainId, CHAIN);
  assert.equal(h.index, height);
  assert.equal(h.previousHash, parent.blockHash);

  assert(Number.isSafeInteger(h.timestamp) && h.timestamp >= 0);
  assert(h.timestamp > parent.header.timestamp);
  assert(h.timestamp > calculateIndependentMedianTimePast(history), "Timestamp violates MTP");

  assert.equal(
    h.difficulty,
    expectedDifficulty(history, height),
    "Difficulty mismatch"
  );

  assert(Number.isSafeInteger(h.nonce) && h.nonce >= 0);
  assert.match(h.transactionRoot, /^[0-9a-f]{64}$/);
  addressValid(h.miner);

  const calculated = blockHash(h);
  assert.equal(block.blockHash, calculated, "Block hash mismatch");
  assert(verifyPoW(calculated, h.difficulty), "Invalid Proof of Work");

  const ids = block.transactions.map(verifyTransaction);
  assert.equal(merkleRoot(ids), h.transactionRoot, "Merkle root mismatch");

  const execution = executeTransactions(
    state, block.transactions, h.miner, height
  );

  if (height >= INDEPENDENT_STATE_ROOT_HEIGHT) {
    assert.match(h.stateRoot, /^[0-9a-f]{64}$/);

    assert.equal(
      h.stateRoot,
      independentStateRoot(execution.state),
      "Independent state root mismatch"
    );
  }

  return {
    ...execution,
    hash: calculated,
    difficulty: h.difficulty
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
try {
  console.log("\nGENESIS V4 INDEPENDENT VERIFIER");
  console.log("================================");

  const genesis = readJSON("genesis-v4-testnet-genesis.json");
  validateGenesis(genesis);

  console.log("Genesis: independently verified");

  const files = fs.readdirSync(".")
    .map(name => {
      const match = name.match(/^genesis-v4-block-(\d+)\.json$/);
      return match ? { name, height: Number(match[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.height - b.height);

  let state = {
    balances: {},
    nonces: {},
    totalSupply: "0",
    pendingFees: "0"
  };

  let parent = genesis;
  const history = [genesis];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const height = i + 1;

    assert.equal(file.height, height, "Missing or duplicated block height");

    const block = readJSON(file.name);
    const result = validateBlock(block, parent, history, state, height);

    state = result.state;
    parent = block;
    history.push(block);

    console.log(
      `Block ${height}: VALID | PoW: VALID | Difficulty: ${result.difficulty} | Transactions: ${result.transactionCount}`
    );
  }


  const candidatePath = "genesis-v4-block-3-candidate.json";

  if (fs.existsSync(candidatePath)) {
    assert.equal(history.length, 3, "Expected existing chain height 2");
    assert.equal(
      fs.existsSync("genesis-v4-block-3.json"),
      false,
      "Block 3 already exists as a committed block"
    );

    const candidate = readJSON(candidatePath);

    assert(
      candidate.header.timestamp <= Date.now() + 120000,
      "Candidate timestamp is too far in the future"
    );

    const result = validateBlock(
      candidate,
      parent,
      history,
      state,
      history.length
    );

    state = result.state;
    parent = candidate;
    history.push(candidate);

    console.log(
      `Candidate Block 3: VALID | PoW: VALID | Difficulty: ${result.difficulty} | Transactions: ${result.transactionCount}`
    );
    console.log("Candidate hash:", result.hash);
    console.log("Candidate fees:", result.fees);
    console.log("Candidate subsidy:", result.subsidy);
    console.log("Candidate miner reward:", result.reward);
  }

  console.log("\nINDEPENDENT VERIFICATION PASSED");
  console.log("Validated height:", history.length - 1);
  console.log("Validated blocks:", history.length);
  console.log("Final supply:", state.totalSupply);
  console.log("Final balances:", Object.keys(state.balances).length);
  console.log("\nINDEPENDENT LEDGER DETAILS");
  console.log("Balances:", JSON.stringify(state.balances, null, 2));
  console.log("Nonces:", JSON.stringify(state.nonces, null, 2));

  console.log("Final tip:", parent.blockHash);
  console.log("Saved state files were not trusted.");
} catch (error) {
  console.error("\nINDEPENDENT VERIFICATION FAILED");
  console.error(error.message);
  process.exitCode = 1;
}
}


export { readJSON as readIndependentJSON };

export function verifyIndependentChain(blocks) {
  assert(Array.isArray(blocks) && blocks.length > 0);

  const genesis = blocks[0];

  validateGenesis(genesis);

  let state = {
    balances: {},
    nonces: {},
    totalSupply: "0",
    pendingFees: "0"
  };

  let parent = genesis;
  const history = [genesis];

  let cumulativeWork = 0n;

  for (let height = 1; height < blocks.length; height++) {
    const block = blocks[height];

    const result = validateBlock(
      block,
      parent,
      history,
      state,
      height
    );

    state = result.state;

    cumulativeWork += 2n ** BigInt(result.difficulty);

    parent = block;
    history.push(block);
  }

  return {
    height: blocks.length - 1,
    blockCount: blocks.length,
    tipHash: parent.blockHash,
    cumulativeWork,
    state
  };
}
