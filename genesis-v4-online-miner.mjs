import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

import {
  calculateBlockHash,
  hasValidProof
} from "./genesis-v4-miner.mjs";

import {
  calculateExpectedDifficulty
} from "./genesis-v4-difficulty.mjs";

import {
  calculateMedianTimePast, assertBlockResourceLimits
} from "./genesis-v4-consensus.mjs";

import {
  calculateTransactionRoot
} from "./genesis-v4-block-transactions.mjs";

import {
  transactionId
} from "./genesis-v4-transaction.mjs";

import {
  validateAddress
} from "./genesis-v4-state.mjs";

import {
  requiresStateRoot,
  calculateStateRoot
} from "./genesis-v4-state-root.mjs";

import {
  validateBlockTransactions
} from "./genesis-v4-block-transactions.mjs";

export class GenesisOnlineMiner {
  constructor(node) {
    assert(node && typeof node.appendBlock === "function");

    this.node = node;
    this.active = null;
    this.closed = false;
  }

  async mine({
    miner,
    maxTransactions = 1000,
    maxNonce = 10000000
  } = {}) {
    assert(!this.closed, "Miner is closed");
    assert(!this.active, "Mining already in progress");

    validateAddress(miner);

    assert(
      Number.isSafeInteger(maxTransactions) &&
      maxTransactions >= 0 &&
      maxTransactions <= 1000
    );

    assert(
      Number.isSafeInteger(maxNonce) &&
      maxNonce >= 0
    );

    const node = this.node;
    const status = node.getStatus();
    const parent = node.chainHistory.at(-1);

    assert.equal(parent.blockHash, status.lastBlockHash);

    const height = status.height + 1;
    const now = node.now();

    const mtp = calculateMedianTimePast(
      node.chainHistory.slice(-11)
        .map(block => block.header.timestamp)
    );

    const timestamp = Math.max(
      now,
      parent.header.timestamp + 1,
      mtp + 1
    );

    assert(timestamp <= now + node.futureLimitMs);

    const transactions = structuredClone(
      node.getMiningTransactions({ maxTransactions })
    );

    const header = {
      version: 4,
      chainId: "GENESIS-V4-TESTNET-1",
      index: height,
      previousHash: status.lastBlockHash,
      timestamp,
      difficulty: calculateExpectedDifficulty(
        node.chainHistory,
        height
      ),
      nonce: 0,
      transactionRoot: calculateTransactionRoot(
        transactions.map(transactionId)
      ),
      miner
    };

    if (requiresStateRoot(height)) {
      const execution = validateBlockTransactions(
        { header, transactions },
        node.state
      );

      header.stateRoot = calculateStateRoot(execution.state);
    }

    assertBlockResourceLimits({ header: { ...header, nonce: maxNonce },
      blockHash: "0".repeat(64), transactions }, height);

    const worker = new Worker(
      new URL(
        "./genesis-v4-mining-worker.mjs",
        import.meta.url
      ),
      {
        execArgv: [],
        workerData: { header, maxNonce }
      }
    );

    const job = {
      worker,
      cancelled: false,
      done: null
    };

    this.active = job;

    job.done = (async () => {
      try {
        const result = await new Promise(
          (resolve, reject) => {
            let message;

            worker.once("message", value => {
              message = value;
            });

            worker.once("error", reject);

            worker.once("exit", code => {
              if (job.cancelled) {
                resolve({ type: "CANCELLED" });
              } else if (code !== 0 || !message) {
                reject(new Error(
                  `Mining worker exited: ${code}`
                ));
              } else {
                resolve(message);
              }
            });
          }
        );

        if (job.cancelled || this.closed) {
          return { status: "CANCELLED" };
        }

        if (result.type === "EXHAUSTED") {
          return {
            status: "EXHAUSTED",
            hashesTried: result.hashesTried
          };
        }

        assert.equal(result.type, "MINED");

        assert(
          Number.isSafeInteger(result.header.nonce) &&
          result.header.nonce >= 0 &&
          result.header.nonce <= maxNonce
        );

        assert.deepEqual(result.header, {
          ...header,
          nonce: result.header.nonce
        });

        assert.equal(
          calculateBlockHash(result.header),
          result.blockHash
        );

        assert(
          hasValidProof(
            result.blockHash,
            header.difficulty
          )
        );

        const current = node.getStatus();

        if (
          current.height !== status.height ||
          current.lastBlockHash !== status.lastBlockHash
        ) {
          return { status: "STALE" };
        }

        const block = {
          header: result.header,
          blockHash: result.blockHash,
          transactions
        };

        const commit = node.appendBlock(block);

        assert.equal(
          commit.committed,
          true,
          "Mined block was not committed"
        );

        return {
          status: "MINED",
          block,
          commit,
          hashesTried: result.hashesTried,
          elapsedMs: result.elapsedMs,
          transactionsMined: transactions.length
        };

      } finally {
        try {
          await worker.terminate();
        } finally {
          if (this.active === job) {
            this.active = null;
          }
        }
      }
    })();

    return job.done;
  }

  async cancel() {
    const job = this.active;

    if (!job) return false;

    job.cancelled = true;

    await workerTermination(job);

    return true;
  }

  async close() {
    this.closed = true;
    await this.cancel();
  }
}

async function workerTermination(job) {
  await job.worker.terminate();
  await job.done;
}
