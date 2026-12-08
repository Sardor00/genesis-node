import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import canonicalizeJCS from "canonicalize";

import { GenesisStorage } from "./genesis-v4-storage.mjs";
import { GenesisProcessLock } from "./genesis-v4-process-lock.mjs";
import { GenesisGenerationStorage } from "./genesis-v4-generation-storage.mjs";
import { validateCandidateChain, extendValidatedCandidate } from "./genesis-v4-chain-validation.mjs";
import { reorganizeToCandidate } from "./genesis-v4-reorganization.mjs";
import { GenesisMempool } from "./genesis-v4-mempool.mjs";
import { GenesisMempoolStorage } from "./genesis-v4-mempool-storage.mjs";
import { transactionId } from "./genesis-v4-transaction.mjs";

import {
  createInitialState,
  validateState
} from "./genesis-v4-state.mjs";

import {
  validateBlockConsensus
} from "./genesis-v4-consensus.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";

function hashGenesis(genesis) {
  const payload = Buffer.concat([
    Buffer.from("GENESIS-V4-BLOCK", "ascii"),
    Buffer.from([0]),
    Buffer.from(canonicalizeJCS(genesis.header), "utf8")
  ]);

  return crypto.createHash("sha256")
    .update(payload)
    .digest("hex");
}

function hashHeader(header) {
  return crypto.createHash("sha256")
    .update(Buffer.concat([
      Buffer.from("GENESIS-V4-BLOCK", "ascii"),
      Buffer.from([0]),
      Buffer.from(canonicalizeJCS(header), "utf8")
    ]))
    .digest("hex");
}

export class GenesisNode {
  constructor({
    directory = "./genesis-v4-data",
    genesisFile = "./genesis-v4-testnet-genesis.json",
    genesisValidator = "./genesis-v4-validate.mjs",
    now = () => Date.now(),
    futureLimitMs = 120000,
    generationMode = false,
    chunkedIndex = false,
    maxReorgDepth = 100,
    mempoolOptions = {}
  } = {}) {
    this.directory = path.resolve(directory);
    this.processLock = new GenesisProcessLock(
      path.join(this.directory, ".genesis-node.lock")
    );
    this.storage = null;
    this.generationMode = generationMode;
    assert.equal(typeof generationMode, "boolean");
    assert.equal(typeof chunkedIndex, "boolean");
    assert(!chunkedIndex || generationMode, "Chunked index requires generation mode");
    this.chunkedIndex = chunkedIndex;
    assert(Number.isSafeInteger(maxReorgDepth) && maxReorgDepth >= 0);
    this.maxReorgDepth = maxReorgDepth;
    this.generationStorage = null;
    this.validatedChain = null;
    this.acknowledgedGeneration = null;
    this.pendingOrphanRecovery = false;

    this.genesisFile = path.resolve(genesisFile);
    this.genesisValidator = path.resolve(genesisValidator);

    this.chainHistory = [];
    this.state = null;
    this.initialized = false;
    assert.equal(typeof now, "function");
    assert(Number.isSafeInteger(futureLimitMs) && futureLimitMs >= 0);
    this.now = now;
    this.futureLimitMs = futureLimitMs;
    this.deferredBlocks = new Map();
    const { storagePath: mempoolStoragePath, ...poolOptions } = mempoolOptions;
    this.mempool = new GenesisMempool({
      ...poolOptions,
      now: this.now
    });
    assert(
      mempoolStoragePath === undefined ||
      (typeof mempoolStoragePath === "string" && mempoolStoragePath.length > 0),
      "mempoolOptions.storagePath must be a non-empty string"
    );
    this.mempoolStorage = mempoolStoragePath
      ? new GenesisMempoolStorage(mempoolStoragePath, {
          maxBytes: this.mempool.limits.maxBytes
        })
      : null;
    // Observers are non-consensus side effects (e.g. transaction gossip).
    this.transactionAcceptedListeners = new Set();
  }

  #persistMempool() {
    if (!this.mempoolStorage) return;
    const entries = [...this.mempool.entries.values()].map(entry => ({
      tx: entry.tx,
      admittedAt: entry.admittedAt
    }));
    try {
      this.mempoolStorage.save(
        entries,
        this.acknowledgedGeneration
      );
    } catch (error) {
      if (
        error.code ===
        "GENESIS_MEMPOOL_COMMIT_UNCERTAIN"
      ) {
        this.recoveryRequired = true;
        this.initialized = false;
      }

      throw error;
    }
  }

  #restoreMempool() {
    if (!this.mempoolStorage) {
      if (this.generationMode) {
        const active =
          this.generationStorage.loadActiveGeneration();

        assert(
          active.metadata.orphanRecovery === undefined,
          "Persistent mempool required for orphan recovery"
        );
      }

      return;
    }
    this.mempoolStorage.acquireLock();

    try {
      const record = this.mempoolStorage.loadRecord();
      const stored = record.entries;

      this.acknowledgedGeneration =
        record.acknowledgedGeneration;
      const now = this.now();
      assert(Number.isSafeInteger(now) && now >= 0, "Invalid local clock");

      const eligible = stored.filter(entry =>
        now - entry.admittedAt < this.mempool.limits.expirationMs
      );

      this.mempool.revalidate(this.state, {
        confirmedChain: this.chainHistory,
        additionalTransactions: eligible.map(entry => entry.tx),
        now
      });

      const admissionTimes = new Map();
      for (const entry of eligible) {
        try {
          admissionTimes.set(transactionId(entry.tx), entry.admittedAt);
        } catch {}
      }

      for (const entry of this.mempool.entries.values()) {
        const admittedAt = admissionTimes.get(entry.id);
        if (admittedAt !== undefined) entry.admittedAt = admittedAt;
      }

      if (this.generationMode) {
        this.#recoverOrphanTransactions(now);
      }

      this.mempool.pruneExpired(now);
      this.#persistMempool();
      this.pendingOrphanRecovery = false;
    } catch (error) {
      try { this.mempoolStorage.close(); } catch {}
      throw error;
    }
  }

  #recoverOrphanTransactions(now) {
    const active =
      this.generationStorage.loadActiveGeneration();

    const recovery = active.metadata.orphanRecovery;

    if (recovery === undefined) return;

    assert.equal(recovery.version, 1);
    assert.equal(recovery.chainId, CHAIN_ID);

    assert.equal(
      recovery.winningTipHash,
      active.tipHash,
      "Orphan recovery tip mismatch"
    );

    assert.match(
      recovery.previousTipHash ?? "",
      /^[0-9a-f]{64}$/
    );

    assert(
      Number.isSafeInteger(recovery.commonAncestorHeight) &&
      recovery.commonAncestorHeight >= 0 &&
      recovery.commonAncestorHeight <= active.height,
      "Invalid orphan recovery ancestor"
    );

    assert(
      Number.isSafeInteger(recovery.createdAt) &&
      recovery.createdAt >= 0,
      "Invalid orphan recovery timestamp"
    );

    assert(
      Array.isArray(recovery.transactions),
      "Invalid orphan recovery transactions"
    );

    if (
      this.acknowledgedGeneration ===
      active.generationId
    ) {
      return;
    }

    this.pendingOrphanRecovery = true;

    const admittedAt = Math.min(
      now,
      recovery.createdAt
    );

    if (
      now - admittedAt <
      this.mempool.limits.expirationMs
    ) {
      const previousIds = new Set(
        this.mempool.entries.keys()
      );

      this.mempool.revalidate(this.state, {
        confirmedChain: this.chainHistory,
        additionalTransactions: recovery.transactions,
        now
      });

      for (const entry of this.mempool.entries.values()) {
        if (!previousIds.has(entry.id)) {
          entry.admittedAt = admittedAt;
        }
      }
    }

    this.acknowledgedGeneration =
      active.generationId;
  }

  #persistDeferredBlocks(blocks) {
    try {
      return this.storage.saveDeferredBlocks(blocks);
    } catch (error) {
      try {
        const stored = this.storage.loadDeferredBlocks();
        const restored = new Map();
        const tip = this.chainHistory.at(-1);
        const height = this.chainHistory.length - 1;

        for (const block of stored) {
          assert(
            block?.header &&
            Number.isSafeInteger(block.header.index),
            "Invalid deferred recovery entry"
          );

          const index = block.header.index;

          if (index <= height) continue;

          assert(index > 0, "Invalid deferred height");

          assert.match(
            block.header.previousHash ?? "",
            /^[0-9a-f]{64}$/
          );

          if (
            block.header.previousHash !== tip.blockHash
          ) {
            continue;
          }

          assert.equal(
            index,
            height + 1,
            "Unexpected deferred recovery height"
          );

          assert(
            !restored.has(index),
            "Duplicate deferred recovery entry"
          );

          const checked = validateBlockConsensus({
            block,
            parentBlock: tip,
            parentState: this.state,
            chainHistory: this.chainHistory
          });

          validateState(checked.state);
          restored.set(index, block);
        }

        this.deferredBlocks = restored;

      } catch (recoveryError) {
        this.recoveryRequired = true;
        this.initialized = false;

        const failure = new Error(
          "Deferred queue reconciliation failed",
          { cause: recoveryError }
        );

        failure.code = "GENESIS_DEFERRED_RECOVERY_REQUIRED";
        failure.storageError = error;

        throw failure;
      }

      // Visible queue recovered, but the original
      // write must not be reported as durable.
      throw error;
    }
  }

  #requireRecovery(error) {
    if (error?.code === "GENESIS_COMMIT_UNCERTAIN") {
      this.recoveryRequired = true;
      this.initialized = false;
    }

    throw error;
  }

  initialize() {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: close node and create a new instance"
    );

    assert(!this.initialized, "Node already initialized");

    this.processLock.acquire();

    try {
      assert(
        !fs.existsSync(path.join(this.directory, ".commit-lock")),
        "Legacy commit lock exists; verify old node is stopped before migration"
      );

      this.storage = new GenesisStorage(this.directory);

      this.generationStorage = this.generationMode
        ? new GenesisGenerationStorage(this.directory, { chunkedIndex: this.chunkedIndex })
        : null;

      return this.#initializeOwned();

    } catch (error) {
      this.initialized = false;

      if (error?.code === "GENESIS_COMMIT_UNCERTAIN") {
        this.recoveryRequired = true;
      }

      try {
        this.mempoolStorage?.close();
      } finally {
        this.processLock.release();
      }

      throw error;
    }
  }

  #initializeOwned() {

    // Verify the frozen genesis configuration and miner identity.
    execFileSync(
      process.execPath,
      [this.genesisValidator],
      { stdio: "ignore" }
    );

    const genesis = JSON.parse(
      fs.readFileSync(this.genesisFile, "utf8")
    );

    assert.equal(genesis.header.chainId, CHAIN_ID);
    assert.equal(genesis.header.index, 0);

    this.chainHistory = [genesis];
    this.state = createInitialState();

    // In generation mode, the single active-generation pointer is authoritative.
    // Validate every stored block again; checksums alone are not consensus validation.
    const hasActiveGeneration = this.generationMode &&
      fs.existsSync(this.generationStorage.activePointerFile);

    if (hasActiveGeneration) {
      const active = this.generationStorage.loadActiveGeneration();
      const format = JSON.parse(fs.readFileSync(this.generationStorage.activePointerFile, "utf8")).payload.format;
      assert(this.chunkedIndex || format === 1, "Chunked ledger requires explicit chunkedIndex writer mode");
      const replayed = validateCandidateChain({
        genesis,
        blocks: active.blocks.slice(1)
      });
      assert.equal(active.height, replayed.height, "Active generation height mismatch");
      assert.equal(active.tipHash, replayed.tipHash, "Active generation tip mismatch");
      assert.equal(active.cumulativeWork, replayed.cumulativeWork, "Active generation work mismatch");
      assert.deepEqual(active.state, replayed.state, "Active generation state differs from replay");

      // Establish pointer durability before resuming operations.
      this.generationStorage.synchronizeActivePointer();

      this.validatedChain = replayed;
      this.chainHistory = replayed.chain;
      this.state = replayed.state;
    }

    const files = hasActiveGeneration ? [] : fs.readdirSync(this.storage.blocksDirectory);

    const heights = files
      .filter(name => name.startsWith("block-") && name.endsWith(".json"))
      .map(name => {
        const match = name.match(/^block-(\d+)\.json$/);
        assert(match, `Invalid stored block filename: ${name}`);

        const height = Number(match[1]);
        assert(Number.isSafeInteger(height) && height >= 1);

        return height;
      })
      .sort((a, b) => a - b);

    for (let i = 0; i < heights.length; i++) {
      const height = heights[i];

      assert.equal(
        height,
        i + 1,
        "Stored chain has a missing block"
      );

      const block = this.storage.loadBlock(height);

      const result = validateBlockConsensus({
        block,
        parentBlock: this.chainHistory.at(-1),
        parentState: this.state,
        chainHistory: this.chainHistory
      });

      this.state = result.state;
      this.chainHistory.push(block);
    }

    validateState(this.state);

    if (this.generationMode && !hasActiveGeneration) {
      // One-time migration from the legacy numbered-block layout.
      this.validatedChain = validateCandidateChain({
        genesis,
        blocks: this.chainHistory.slice(1)
      });
      this.generationStorage.commitGeneration({
        blocks: this.validatedChain.chain,
        state: this.validatedChain.state,
        metadata: { chainId: CHAIN_ID, migratedFromLegacy: true },
        cumulativeWork: this.validatedChain.cumulativeWork
      });
      this.chainHistory = this.validatedChain.chain;
      this.state = this.validatedChain.state;
    }

    // Clean abandoned staging only after successful chain validation.
    if (this.generationMode) {
      assert(
        this.processLock.acquired,
        "Exclusive ownership required for staging cleanup"
      );

      this.generationStorage.discardIncompleteStaging();
    }

    const height = this.chainHistory.length - 1;
    const lastBlock = this.chainHistory.at(-1);

    const blockHash = height === 0
      ? hashGenesis(genesis)
      : crypto.createHash("sha256")
          .update(Buffer.concat([
            Buffer.from("GENESIS-V4-BLOCK", "ascii"),
            Buffer.from([0]),
            Buffer.from(canonicalizeJCS(lastBlock.header), "utf8")
          ]))
          .digest("hex");

    // Rebuild the state cache from the validated chain.
    if (!this.generationMode) {
      this.storage.saveState(this.state, height, blockHash);
      this.storage.saveMetadata({ chainId: CHAIN_ID, height, blockHash });
    }

    // Restore and revalidate persisted deferred blocks.
    const storedDeferred = this.storage.loadDeferredBlocks();
    const restoredDeferred = new Map();
    const currentHeight = this.chainHistory.length - 1;

    for (const block of storedDeferred) {
      assert(
        block && block.header &&
        Number.isSafeInteger(block.header.index),
        "Invalid stored deferred block"
      );

      const height = block.header.index;

      // A block committed before a crash may remain in the queue.
      if (height <= currentHeight) continue;

      assert(height > 0, "Invalid deferred height");

      assert(
        !restoredDeferred.has(height),
        "Duplicate stored deferred block"
      );

      assert.match(
        block.header.previousHash ?? "",
        /^[0-9a-f]{64}$/,
        "Invalid stored deferred parent hash"
      );

      // A reorganization may have committed before
      // deferred queue cleanup reached storage.
      if (
        block.header.previousHash !==
        this.chainHistory.at(-1).blockHash
      ) {
        continue;
      }

      assert.equal(
        height,
        currentHeight + 1,
        "Stored deferred block has an unexpected height"
      );

      const checked = validateBlockConsensus({
        block,
        parentBlock: this.chainHistory.at(-1),
        parentState: this.state,
        chainHistory: this.chainHistory
      });

      validateState(checked.state);
      restoredDeferred.set(height, block);
    }

    this.deferredBlocks = restoredDeferred;

    // Persist the queue after removing any already-committed entries.
    this.#persistDeferredBlocks(
      [...this.deferredBlocks.values()]
    );

    this.#restoreMempool();
    this.initialized = true;

    // Commit any restored block that is now eligible.
    this.reconsiderDeferredBlocks();

    return this.getStatus();
  }

  appendBlock(block) {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");

    assert(
      !this.pendingOrphanRecovery,
      "Pending orphan recovery: restart node before committing"
    );
    assert(this.processLock.acquired, "Node ownership required");



    try {


      const localHeight = this.chainHistory.length - 1;

      // Check durable metadata now; the append commit checks every object once.
      let active = null;
      if (this.generationMode) {
        active = this.generationStorage.loadActiveGenerationSummary();
        assert.equal(active.height, localHeight, "Stale node: active generation height changed");
        assert.equal(active.tipHash, this.validatedChain.tipHash, "Stale node: active generation tip changed");
        assert.equal(active.cumulativeWork, this.validatedChain.cumulativeWork,
          "Stale node: active generation work changed");
        assert.deepEqual(active.state, this.validatedChain.state,
          "Stale node: active generation state changed");
      } else {
        const files = fs.readdirSync(this.storage.blocksDirectory);
        const heights = files
          .filter(name => name.startsWith("block-") && name.endsWith(".json"))
          .map(name => {
            const match = name.match(/^block-(\d+)\.json$/);
            assert(match, `Invalid stored block filename: ${name}`);
            return Number(match[1]);
          })
          .sort((a, b) => a - b);
        for (let i = 0; i < heights.length; i++) {
          assert.equal(heights[i], i + 1, "Stored chain has a missing block");
        }
        const storedHeight = heights.length;
        assert.equal(storedHeight, localHeight,
          "Stale node: stored chain height has changed; restart and reload");
        const storedTip = storedHeight === 0
          ? JSON.parse(fs.readFileSync(this.genesisFile, "utf8"))
          : this.storage.loadBlock(storedHeight);
        assert.equal(hashHeader(storedTip.header), hashHeader(this.chainHistory.at(-1).header),
          "Stale node: stored chain tip does not match");
      }

      const expectedHeight = localHeight + 1;

      assert.equal(
        block?.header?.index,
        expectedHeight,
        "Unexpected block height"
      );

      // Generation-mode state was fully replayed on startup or validated on
      // the preceding commit. Extend only the module-issued immutable prefix.
      // Keep the legacy numbered-block validation path unchanged.
      let result;
      let nextValidatedChain = null;
      if (this.generationMode) {
        assert.equal(this.chainHistory, this.validatedChain.chain,
          "Validated history reference mismatch");
        assert.equal(this.state, this.validatedChain.state,
          "Validated state reference mismatch");
        const extension = extendValidatedCandidate(this.validatedChain, block);
        nextValidatedChain = extension.candidate;
        result = extension.execution;
        // Use the owned, verified copy for deferred storage and time policy.
        block = nextValidatedChain.chain.at(-1);
      } else {
        result = validateBlockConsensus({
          block,
          parentBlock: this.chainHistory.at(-1),
          parentState: this.state,
          chainHistory: this.chainHistory
        });
      }
      validateState(result.state);

    // Local admission policy; consensus remains independent of wall time.
    const localTime = this.now();
    assert(Number.isSafeInteger(localTime) && localTime >= 0,
      "Invalid local clock");

    const admissionCutoff = localTime + this.futureLimitMs;
    assert(Number.isSafeInteger(admissionCutoff), "Invalid admission cutoff");

    if (block.header.timestamp > admissionCutoff) {
      // Deferred blocks do not enter commitGeneration, so retain the full
      // storage verification before writing the deferred queue.
      if (this.generationMode) this.generationStorage.loadActiveGeneration();
      const existing = this.deferredBlocks.get(expectedHeight);

      if (
        existing &&
        existing.header.previousHash ===
          this.chainHistory.at(-1).blockHash
      ) {
        assert.equal(
          hashHeader(existing.header),
          hashHeader(block.header),
          "Conflicting deferred block at the same height"
        );
      }

      const nextDeferred = new Map(this.deferredBlocks);
      nextDeferred.set(
        expectedHeight,
        JSON.parse(JSON.stringify(block))
      );

      this.#persistDeferredBlocks(
        [...nextDeferred.values()]
      );

      this.deferredBlocks = nextDeferred;

      return {
        ...result,
        committed: false,
        deferred: true,
        deferredByMs: block.header.timestamp - localTime,
        eligibleAt: block.header.timestamp - this.futureLimitMs
      };
    }

    if (this.generationMode) {
      try {
        this.generationStorage.commitGeneration({
          blocks: nextValidatedChain.chain,
          state: nextValidatedChain.state,
          metadata: { chainId: CHAIN_ID },
          cumulativeWork: nextValidatedChain.cumulativeWork,
          expectedActive: active
        });
      } catch (error) {
        this.#requireRecovery(error);
      }
      this.validatedChain = nextValidatedChain;
      this.chainHistory = nextValidatedChain.chain;
      this.state = nextValidatedChain.state;
    } else {
      this.storage.saveBlock(block);
      this.chainHistory.push(block);
      this.state = result.state;
    }
    // Mempool is local policy, never consensus state. Rebuild it against the
    // newly committed confirmed state and remove transactions now in-chain.
    this.mempool.revalidate(this.state, { confirmedChain: this.chainHistory });
    let mempoolPersistenceError;
    try {
      this.#persistMempool();
    } catch (error) {
      if (this.recoveryRequired) throw error;
        mempoolPersistenceError = error.message;
    }

    const nextDeferred = new Map(this.deferredBlocks);
    nextDeferred.delete(result.height);

    let deferredCleanupError;
    try {
      this.#persistDeferredBlocks([...nextDeferred.values()]);
      this.deferredBlocks = nextDeferred;
    } catch (error) {
      if (this.recoveryRequired) throw error;
        deferredCleanupError = error.message;
    }

      let cacheUpdated = true;
      let cacheError;

      if (!this.generationMode) {
        try {
          this.storage.saveState(this.state, result.height, result.blockHash);
          this.storage.saveMetadata({ chainId: CHAIN_ID, height: result.height, blockHash: result.blockHash });
        } catch (error) {
          cacheUpdated = false;
          cacheError = error.message;
        }
      }

      return {
        ...result,
        committed: true,
        cacheUpdated,
        ...(cacheError ? { cacheError } : {}),
      ...(deferredCleanupError ? { deferredCleanupError } : {}),
        ...(mempoolPersistenceError ? { mempoolPersistenceError } : {})
      };

    } finally {
      // Exclusive ownership is held for the node lifecycle.
    }
  }

  reorganizeChain(candidateBlocks, { metadata = {} } = {}) {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");

    assert(
      !this.pendingOrphanRecovery,
      "Pending orphan recovery: restart node before committing"
    );
    assert(this.processLock.acquired, "Node ownership required");
    assert(this.generationMode, "Fork choice requires generationMode: true");
    assert(Array.isArray(candidateBlocks), "Candidate blocks must be an array");

    const candidate = validateCandidateChain({
      genesis: this.chainHistory[0],
      blocks: candidateBlocks
    });

    try {

      const active = this.generationStorage.loadActiveGeneration();
      assert.equal(active.tipHash, this.validatedChain.tipHash,
        "Stale node: active generation changed before reorganization");

      let result;

      try {
        result = reorganizeToCandidate({
          current: this.validatedChain,
          candidate,
          storage: this.generationStorage,
          maxReorgDepth: this.maxReorgDepth,
          metadata,
          orphanRecovery: Boolean(this.mempoolStorage),
          recoveryTime: this.now(),
          futureLimitMs: this.futureLimitMs
        });
      } catch (error) {
        this.#requireRecovery(error);
      }
      if (!result.switched) return result;

      // The disk commit has completed. Only now replace in-memory chain/state.
      this.validatedChain = candidate;
      this.chainHistory = candidate.chain;
      this.state = candidate.state;

      let mempoolPersistenceError;

      try {
        if (this.mempoolStorage) {
          this.mempool.revalidate(this.state, {
            confirmedChain: this.chainHistory,
            now: this.now()
          });

          this.#recoverOrphanTransactions(this.now());
          this.#persistMempool();
          this.pendingOrphanRecovery = false;
        } else {
          this.mempool.revalidate(this.state, {
            confirmedChain: this.chainHistory,
            additionalTransactions: result.orphanedTransactions,
            now: this.now()
          });
        }
      } catch (error) {
        this.pendingOrphanRecovery = true;

        if (this.recoveryRequired) {
          throw error;
        }

        mempoolPersistenceError = error.message;
      }

      const nextDeferred = new Map();

      for (const [height, block] of this.deferredBlocks) {
        if (
          height === candidate.height + 1 &&
          block.header.previousHash === candidate.tipHash
        ) {
          nextDeferred.set(height, block);
        }
      }

      // The active chain is already committed.
      // Obsolete local queue entries must not remain
      // active even if queue persistence fails.
      this.deferredBlocks = nextDeferred;
      let deferredCleanupError;
      try {
        this.#persistDeferredBlocks([...nextDeferred.values()]);
        this.deferredBlocks = nextDeferred;
      } catch (error) {
        if (this.recoveryRequired) throw error;
        deferredCleanupError = error.message;
      }
      return {
        ...result,
        ...(deferredCleanupError ? { deferredCleanupError } : {}),
        ...(mempoolPersistenceError ? { mempoolPersistenceError } : {})
      };
    } finally {
      // Exclusive ownership is held for the node lifecycle.
    }
  }

  onTransactionAccepted(listener) {
    assert.equal(typeof listener, "function", "Transaction listener must be a function");
    this.transactionAcceptedListeners.add(listener);
    return () => this.transactionAcceptedListeners.delete(listener);
  }

  submitTransaction(transaction) {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");

    assert(
      !this.pendingOrphanRecovery,
      "Pending orphan recovery: restart node before continuing"
    );
    assert(this.processLock.acquired, "Node ownership required");
    const previousEntries = new Map(
      [...this.mempool.entries].map(([id, entry]) => [
        id,
        { ...entry, tx: JSON.parse(JSON.stringify(entry.tx)) }
      ])
    );
    const previousBytes = this.mempool.bytes;

    const result = this.mempool.add(transaction, this.state, {
      confirmedChain: this.chainHistory
    });

    if (result.accepted && this.mempoolStorage) {
      try {
        this.#persistMempool();
      } catch (error) {
        if (this.recoveryRequired) {
          throw error;
        }

        this.mempool.entries = previousEntries;
        this.mempool.bytes = previousBytes;
        return {
          accepted: false,
          reason: "MEMPOOL_PERSISTENCE_FAILED",
          id: result.id,
          error: error.message
        };
      }
    }
    if (result.accepted && result.id) {
      for (const listener of this.transactionAcceptedListeners) {
        try {
          Promise.resolve(listener(result.id, transaction)).catch(() => {});
        } catch {
          // Gossip/listener failures must never change transaction admission.
        }
      }
    }
    return result;
  }

  getMiningTransactions({ maxTransactions } = {}) {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");

    assert(
      !this.pendingOrphanRecovery,
      "Pending orphan recovery: restart node before continuing"
    );
    assert(this.processLock.acquired, "Node ownership required");
    return this.mempool.getExecutableTransactions(this.state,
      maxTransactions === undefined ? {} : { maxTransactions });
  }

  getMempoolStatus() {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");
    assert(this.processLock.acquired, "Node ownership required");
    return this.mempool.getStatus();
  }

  getMempoolTransactionIds() {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );

    assert(this.initialized, "Initialize node first");

    assert(
      !this.pendingOrphanRecovery,
      "Pending orphan recovery: restart node before continuing"
    );

    assert(
      this.processLock.acquired,
      "Node ownership required"
    );

    return this.mempool.getTransactionIds();
  }

  getMempoolTransaction(id) {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");
    assert(this.processLock.acquired, "Node ownership required");
    return this.mempool.getTransaction(id);
  }

  reconsiderDeferredBlocks() {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");

    assert(
      !this.pendingOrphanRecovery,
      "Pending orphan recovery: restart node before continuing"
    );
    assert(this.processLock.acquired, "Node ownership required");

    const outcomes = [];
    const entries = [...this.deferredBlocks.entries()]
      .sort((a, b) => a[0] - b[0]);

    for (const [height, block] of entries) {
      const currentHeight = this.chainHistory.length - 1;

      const staleHeight = height <= currentHeight;

      const obsoleteParent =
        block.header.previousHash !==
          this.chainHistory.at(-1).blockHash;

      if (staleHeight || obsoleteParent) {
        const nextDeferred = new Map(this.deferredBlocks);
        nextDeferred.delete(height);

        this.#persistDeferredBlocks(
          [...nextDeferred.values()]
        );

        this.deferredBlocks = nextDeferred;

        outcomes.push({
          height,
          committed: false,
          rejected: true,
          reason: staleHeight
            ? "STALE_DEFERRED_BLOCK"
            : "OBSOLETE_DEFERRED_PARENT"
        });

        continue;
      }

      if (height !== currentHeight + 1) continue;

      try {
        outcomes.push(this.appendBlock(block));
      } catch (error) {
        if (
          error?.code === "GENESIS_COMMIT_UNCERTAIN" ||
          this.recoveryRequired
        ) {
          throw error;
        }

        outcomes.push({
          height,
          committed: false,
          error: error.message
        });
      }
    }

    return outcomes;
  }

  close() {
    this.initialized = false;

    try {
      if (this.mempoolStorage) {
        this.mempoolStorage.close();
      }
    } finally {
      this.processLock.release();
    }
  }

  getStatus() {
    assert(
      !this.recoveryRequired,
      "Uncertain commit: node recovery required"
    );
    assert(this.initialized, "Initialize node first");
    assert(this.processLock.acquired, "Node ownership required");

    const lastBlock = this.chainHistory.at(-1);

    return {
      chainId: CHAIN_ID,
      height: this.chainHistory.length - 1,
      blockCount: this.chainHistory.length,
      deferredBlockCount: this.deferredBlocks.size,
      lastBlockHash: this.chainHistory.length === 1
        ? hashGenesis(lastBlock)
        : crypto.createHash("sha256")
            .update(Buffer.concat([
              Buffer.from("GENESIS-V4-BLOCK", "ascii"),
              Buffer.from([0]),
              Buffer.from(canonicalizeJCS(lastBlock.header), "utf8")
            ]))
            .digest("hex"),
      totalSupply: this.state.totalSupply,
      mempool: this.mempool.getStatus(),
      ...(this.generationMode && this.validatedChain
        ? { cumulativeWork: this.validatedChain.cumulativeWork.toString() }
        : {})
    };
  }
}
