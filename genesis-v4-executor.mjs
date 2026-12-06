import assert from "node:assert/strict";

import {
  MAX_SUPPLY,
  validateState
} from "./genesis-v4-state.mjs";

import {
  verifyTransaction,
  transactionId
} from "./genesis-v4-transaction.mjs";

export function applyTransactions(state, transactions) {
  assert(Array.isArray(transactions), "Transactions must be an array");

  validateState(state);

  const next = {
    ...state,
    balances: { ...state.balances },
    nonces: { ...(state.nonces ?? {}) },
    pendingFees: state.pendingFees ?? "0"
  };

  for (const [address, nonce] of Object.entries(next.nonces)) {
    assert(/^TGEN4[A-F0-9]{48}$/.test(address));
    assert(Number.isSafeInteger(nonce) && nonce >= 0);
  }

  let totalFees = BigInt(next.pendingFees);
  const transactionIds = [];

  for (const tx of transactions) {
    // Verify the complete signed transaction.
    verifyTransaction(tx);

    const amount = BigInt(tx.amountUnits);
    const fee = BigInt(tx.feeUnits);

    assert(amount <= MAX_SUPPLY, "Amount exceeds maximum supply");
    assert(fee <= MAX_SUPPLY, "Fee exceeds maximum supply");

    const sender = tx.sender;
    const recipient = tx.recipient;

    const previousNonce = next.nonces[sender] ?? 0;

    assert(previousNonce < Number.MAX_SAFE_INTEGER,
      "Sender nonce exhausted");

    assert.equal(
      tx.nonce,
      previousNonce + 1,
      "Invalid or out-of-order transaction nonce"
    );

    const senderBalance = BigInt(
      next.balances[sender] ?? "0"
    );

    assert(senderBalance >= amount + fee,
      "Insufficient sender balance");

    totalFees += fee;

    assert(totalFees <= MAX_SUPPLY,
      "Aggregate fees exceed maximum supply");

    // Debit the sender.
    next.balances[sender] =
      (senderBalance - amount - fee).toString();

    // Credit the recipient. This also handles self-transfers.
    const recipientBalance = BigInt(
      next.balances[recipient] ?? "0"
    );

    next.balances[recipient] =
      (recipientBalance + amount).toString();

    // Record nonce and accumulate fees.
    next.nonces[sender] = tx.nonce;
    next.pendingFees = totalFees.toString();

    transactionIds.push(transactionId(tx));
  }

  // Confirm that balances plus pending fees still equal supply.
  validateState(next);

  return {
    state: next,
    transactionIds,
    transactionsProcessed: transactions.length,
    feesCollected: totalFees.toString()
  };
}
