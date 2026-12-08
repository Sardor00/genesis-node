import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import os from "node:os";
import { GenesisGenerationStorage } from "./genesis-v4-generation-storage.mjs";

import {
    transactionId
} from "./genesis-v4-transaction.mjs";

import {
    calculateBlockHash,
    hasValidProof
} from "./genesis-v4-miner.mjs";

const root = path.resolve("live-explorer-test-data");

const output = path.join(
    os.homedir(),
    "genesis-website",
    "data",
    "live-blockchain.json"
);

const storage = new GenesisGenerationStorage(root, { readOnly: true });
const activeFile = storage.activePointerFile;
const activeRaw = fs.readFileSync(activeFile, "utf8");
const active = storage.loadActiveGeneration();
const state = active.state;
const manifest = {
    height: active.height,
    tipHash: active.tipHash,
    blockCount: active.blocks.length,
    cumulativeWork: active.cumulativeWork.toString()
};

const blocks = [];
const transactions = [];
const seenTransactions = new Set();

for (const block of active.blocks) {
    const header = block.header;
    const entry = { height: blocks.length };
    assert.equal(header.index, entry.height);

    assert.equal(
        header.chainId,
        "GENESIS-V4-TESTNET-1"
    );

    assert.equal(
        calculateBlockHash(header),
        block.blockHash
    );

    assert.ok(
        hasValidProof(block.blockHash, header.difficulty)
    );

    if (blocks.length > 0) {
        assert.equal(
            header.previousHash,
            blocks.at(-1).hash
        );
    }

    const txIds = [];

    for (const tx of block.transactions) {
        const id = transactionId(tx);

        assert.ok(!seenTransactions.has(id));
        seenTransactions.add(id);

        txIds.push(id);

        transactions.push({
            id,
            blockHeight: entry.height,
            sender: tx.sender,
            recipient: tx.recipient,
            amountUnits: tx.amountUnits,
            feeUnits: tx.feeUnits,
            nonce: tx.nonce,
            timestamp: tx.timestamp
        });
    }

    blocks.push({
        height: entry.height,
        hash: block.blockHash,
        previousHash: header.previousHash,
        timestamp: header.timestamp,
        difficulty: header.difficulty,
        nonce: header.nonce,
        miner: header.miner,
        transactionRoot: header.transactionRoot,
        transactionCount: txIds.length,
        transactions: txIds
    });
}

assert.equal(blocks.at(-1).hash, manifest.tipHash);

const balanceTotal = Object.values(state.balances)
    .reduce((sum, value) => sum + BigInt(value), 0n);

assert.equal(
    balanceTotal + BigInt(state.pendingFees),
    BigInt(state.totalSupply)
);

const snapshot = {
    format: 1,
    network: "GENESIS V4 TESTNET",
    chainId: "GENESIS-V4-TESTNET-1",
    mode: "historical-snapshot",
    exportedAt: new Date().toISOString(),
    decimals: 8,
    height: manifest.height,
    blockCount: manifest.blockCount,
    tipHash: manifest.tipHash,
    cumulativeWork: manifest.cumulativeWork,
    totalSupplyUnits: state.totalSupply,
    transactionCount: transactions.length,
    balances: state.balances,
    nonces: state.nonces,
    blocks,
    transactions
};

assert.equal(
    fs.readFileSync(activeFile, "utf8"),
    activeRaw,
    "Active generation changed during export"
);

fs.mkdirSync(path.dirname(output), {
    recursive: true
});

const temporary = `${output}.${process.pid}.tmp`;

fs.writeFileSync(
    temporary,
    JSON.stringify(snapshot, null, 2),
    { mode: 0o600, flag: "wx" }
);

fs.renameSync(temporary, output);

console.log("===== GENESIS EXPLORER EXPORT =====");
console.log("Height:", snapshot.height);
console.log("Blocks:", snapshot.blockCount);
console.log("Transactions:", snapshot.transactionCount);
console.log("Chainwork:", snapshot.cumulativeWork);
console.log("Supply units:", snapshot.totalSupplyUnits);
console.log("PASS: Block hashes and proof of work");
console.log("PASS: Canonical parent linkage");
console.log("PASS: Unique transaction IDs");
console.log("PASS: Supply invariant");
console.log("PASS: Public snapshot exported");
console.log("Output:", output);
