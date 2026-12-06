import assert from "node:assert/strict";
import canonicalizeJCS from "canonicalize";
import { verifyTransaction, transactionId } from "./genesis-v4-transaction.mjs";
import { applyTransactions } from "./genesis-v4-executor.mjs";

const DEFAULTS = Object.freeze({
  maxTransactions: 10_000,
  maxBytes: 64 * 1024 * 1024,
  maxTransactionsPerSender: 100,
  maxBytesPerSender: 1024 * 1024,
  maxFutureNonceGap: 64,
  expirationMs: 24 * 60 * 60 * 1000
});

function canonicalBytes(tx) {
  const encoded = canonicalizeJCS(tx);
  assert.equal(typeof encoded, "string", "Transaction canonicalization failed");
  return Buffer.byteLength(encoded, "utf8");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Local, non-consensus transaction pool. It never mutates confirmed state. */
export class GenesisMempool {
  constructor({
    now = () => Date.now(),
    maxTransactions = DEFAULTS.maxTransactions,
    maxBytes = DEFAULTS.maxBytes,
    maxTransactionsPerSender = DEFAULTS.maxTransactionsPerSender,
    maxBytesPerSender = DEFAULTS.maxBytesPerSender,
    maxFutureNonceGap = DEFAULTS.maxFutureNonceGap,
    expirationMs = DEFAULTS.expirationMs
  } = {}) {
    assert.equal(typeof now, "function");
    for (const [name, value] of Object.entries({ maxTransactions, maxBytes, maxTransactionsPerSender, maxBytesPerSender, maxFutureNonceGap, expirationMs })) {
      assert(Number.isSafeInteger(value) && value >= 0, `${name} must be a nonnegative safe integer`);
    }
    assert(maxTransactions > 0 && maxBytes > 0 && maxTransactionsPerSender > 0 && maxBytesPerSender > 0 && expirationMs > 0);
    this.now = now;
    this.limits = { maxTransactions, maxBytes, maxTransactionsPerSender, maxBytesPerSender, maxFutureNonceGap, expirationMs };
    this.entries = new Map();
    this.bytes = 0;
  }

  pruneExpired(now = this.now()) {
    assert(Number.isSafeInteger(now) && now >= 0);
    let removed = 0;
    for (const [id, entry] of this.entries) {
      if (now - entry.admittedAt >= this.limits.expirationMs) {
        this.entries.delete(id);
        this.bytes -= entry.bytes;
        removed++;
      }
    }
    return removed;
  }

  #senderEntries(sender) {
    return [...this.entries.values()]
      .filter(entry => entry.tx.sender === sender)
      .sort((a, b) => a.tx.nonce - b.tx.nonce || a.id.localeCompare(b.id));
  }

  #confirmedIds(chain) {
    const ids = new Set();
    for (const block of chain ?? []) {
      for (const tx of block.transactions ?? []) ids.add(transactionId(tx));
    }
    return ids;
  }

  add(tx, confirmedState, { now = this.now(), confirmedChain = [] } = {}) {
    assert(confirmedState && typeof confirmedState === "object", "Confirmed state is required");
    assert(Number.isSafeInteger(now) && now >= 0, "Invalid admission time");
    this.pruneExpired(now);
    verifyTransaction(tx);
    const id = transactionId(tx);
    if (this.entries.has(id)) return { accepted: false, reason: "DUPLICATE", id };
    if (this.#confirmedIds(confirmedChain).has(id)) return { accepted: false, reason: "ALREADY_CONFIRMED", id };

    const confirmedNonce = confirmedState.nonces?.[tx.sender] ?? 0;
    assert(Number.isSafeInteger(confirmedNonce) && confirmedNonce >= 0, "Invalid confirmed sender nonce");
    if (tx.nonce <= confirmedNonce) return { accepted: false, reason: "NONCE_TOO_LOW", id };
    if (tx.nonce > confirmedNonce + 1 + this.limits.maxFutureNonceGap) {
      return { accepted: false, reason: "FUTURE_NONCE_GAP", id };
    }

    const senderEntries = this.#senderEntries(tx.sender);
    if (senderEntries.some(entry => entry.tx.nonce === tx.nonce)) {
      return { accepted: false, reason: "NONCE_CONFLICT", id };
    }
    // For the next confirmed nonce, reject transactions that cannot execute
    // against confirmed funds. Future nonces may remain queued until their
    // missing predecessors arrive; no unconfirmed balance is reserved.
    if (tx.nonce === confirmedNonce + 1) {
      try {
        applyTransactions(confirmedState, [tx]);
      } catch {
        return { accepted: false, reason: "INSUFFICIENT_FUNDS_OR_INVALID_STATE", id };
      }
    }
    if (senderEntries.length >= this.limits.maxTransactionsPerSender) return { accepted: false, reason: "SENDER_TRANSACTION_LIMIT", id };

    const bytes = canonicalBytes(tx);
    const senderBytes = senderEntries.reduce((sum, entry) => sum + entry.bytes, 0);
    if (senderBytes + bytes > this.limits.maxBytesPerSender) return { accepted: false, reason: "SENDER_BYTE_LIMIT", id };
    if (this.entries.size >= this.limits.maxTransactions) return { accepted: false, reason: "MEMPOOL_TRANSACTION_LIMIT", id };
    if (this.bytes + bytes > this.limits.maxBytes) return { accepted: false, reason: "MEMPOOL_BYTE_LIMIT", id };

    this.entries.set(id, { id, tx: clone(tx), bytes, admittedAt: now });
    this.bytes += bytes;
    return { accepted: true, id, bytes, status: tx.nonce === confirmedNonce + 1 ? "READY_CANDIDATE" : "FUTURE_NONCE" };
  }

  /** Returns a deterministic executable prefix, validated against evolving candidate state. */
  getExecutableTransactions(confirmedState, { maxTransactions = 1000 } = {}) {
    assert(Number.isSafeInteger(maxTransactions) && maxTransactions >= 0 && maxTransactions <= 1000, "Block transaction selection limit must be between 0 and 1000");
    this.pruneExpired();
    const bySender = new Map();
    for (const entry of this.entries.values()) {
      const list = bySender.get(entry.tx.sender) ?? [];
      list.push(entry);
      bySender.set(entry.tx.sender, list);
    }
    const ordered = [];
    for (const sender of [...bySender.keys()].sort()) {
      const list = bySender.get(sender).sort((a, b) => a.tx.nonce - b.tx.nonce || a.id.localeCompare(b.id));
      let expected = (confirmedState.nonces?.[sender] ?? 0) + 1;
      for (const entry of list) {
        if (entry.tx.nonce !== expected) break;
        ordered.push(entry);
        expected++;
      }
    }
    // Stable global order makes each node's local selection reproducible.
    ordered.sort((a, b) => a.tx.sender.localeCompare(b.tx.sender) || a.tx.nonce - b.tx.nonce || a.id.localeCompare(b.id));

    const selected = [];
    const blockedSenders = new Set();
    let candidateState = clone(confirmedState);
    for (const entry of ordered) {
      if (blockedSenders.has(entry.tx.sender)) continue;
      if (selected.length >= maxTransactions) break;
      try {
        const result = applyTransactions(candidateState, [entry.tx]);
        candidateState = result.state;
        selected.push(clone(entry.tx));
      } catch {
        // An unaffordable/otherwise non-executable transaction blocks later
        // nonces from that sender; later entries are not considered executable.
        blockedSenders.add(entry.tx.sender);
      }
    }
    return selected;
  }

  removeConfirmed(blocks) {
    const ids = new Set();
    for (const block of blocks ?? []) for (const tx of block.transactions ?? []) ids.add(transactionId(tx));
    let removed = 0;
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      this.entries.delete(id);
      this.bytes -= entry.bytes;
      removed++;
    }
    return removed;
  }

  /** Rebuild after a new confirmed state; optionally reconsider transactions orphaned by a reorg. */
  revalidate(confirmedState, { confirmedChain = [], additionalTransactions = [], now = this.now() } = {}) {
    const candidates = [...this.entries.values()].map(entry => ({ tx: entry.tx, admittedAt: entry.admittedAt }));
    for (const tx of additionalTransactions) candidates.push({ tx, admittedAt: now });
    this.entries.clear();
    this.bytes = 0;
    const seen = new Set();
    const outcomes = [];
    candidates.sort((a, b) => {
      // Malformed persisted entries must reach transaction validation,
      // not crash the sort before validation can reject them.
      const senderA = typeof a?.tx?.sender === "string" ? a.tx.sender : "";
      const senderB = typeof b?.tx?.sender === "string" ? b.tx.sender : "";
      const senderOrder = senderA.localeCompare(senderB);
      if (senderOrder !== 0) return senderOrder;

      const nonceA = Number.isSafeInteger(a?.tx?.nonce) ? a.tx.nonce : 0;
      const nonceB = Number.isSafeInteger(b?.tx?.nonce) ? b.tx.nonce : 0;
      return nonceA - nonceB;
    });
    for (const candidate of candidates) {
      if (now - candidate.admittedAt >= this.limits.expirationMs) {
        outcomes.push({ accepted: false, reason: "EXPIRED" });
        continue;
      }
      let id;
      try {
        id = transactionId(candidate.tx);
      } catch {
        outcomes.push({ accepted: false, reason: "INVALID_TRANSACTION" });
        continue;
      }

      if (seen.has(id)) continue;
      seen.add(id);

      let outcome;
      try {
        outcome = this.add(candidate.tx, confirmedState, { now, confirmedChain });
      } catch {
        // Invalid signatures or transaction structures must not abort node startup.
        outcome = { accepted: false, reason: "INVALID_TRANSACTION", id };
      }

      outcomes.push(outcome);
      if (outcome.accepted) {
        this.entries.get(outcome.id).admittedAt = candidate.admittedAt;
      }
    }
    return outcomes;
  }

  getStatus() {
    this.pruneExpired();
    const senders = new Set([...this.entries.values()].map(entry => entry.tx.sender));
    return { transactionCount: this.entries.size, bytes: this.bytes, senderCount: senders.size, limits: { ...this.limits } };
  }

  getTransaction(id) {
    assert(
      typeof id === "string" &&
      /^[0-9a-f]{64}$/.test(id),
      "Invalid transaction ID"
    );

    const now = this.now();

    assert(Number.isSafeInteger(now) && now >= 0);

    const entry = this.entries.get(id);

    if (!entry) return null;

    if (
      now - entry.admittedAt >=
      this.limits.expirationMs
    ) {
      return null;
    }

    return clone(entry.tx);
  }

  getTransactionIds() {
    const now = this.now();

    assert(Number.isSafeInteger(now) && now >= 0);

    return [...this.entries.values()]
      .filter(entry =>
        now - entry.admittedAt <
        this.limits.expirationMs
      )
      .map(entry => entry.id)
      .sort();
  }

  getTransactions() {
    return [...this.entries.values()]
      .sort((a, b) => a.tx.sender.localeCompare(b.tx.sender) || a.tx.nonce - b.tx.nonce || a.id.localeCompare(b.id))
      .map(entry => clone(entry.tx));
  }
}
