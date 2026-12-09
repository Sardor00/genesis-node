import {walletBase,pilotAuthorization} from "./endpoint.mjs"
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
    createV4SignedTransaction,
    deriveV4AddressFromPublicKey,
    publicKeyHexFromPrivateKey
} from "./genesis-v4-wallet-transaction.mjs";

import {
    verifyTransaction,
    transactionId
} from "./genesis-v4-transaction.mjs";

import {
    getAccount
} from "./network-client.mjs";

import {
    validateAddress
} from "../integration/genesis-v4-state.mjs";

const MAX_SUPPLY = 2100000000000000n;
const UNITS_PER_GEN = 100000000n;

export function parseGEN(value) {
    assert.equal(typeof value, "string");

    assert(value.length <= 32);

    assert.match(
        value,
        /^(0|[1-9][0-9]*)(\.[0-9]{1,8})?$/,
        "Invalid GEN amount"
    );

    const [whole, fraction = ""] = value.split(".");

    const units =
        BigInt(whole) * UNITS_PER_GEN +
        BigInt(fraction.padEnd(8, "0"));

    assert(
        units <= MAX_SUPPLY,
        "Amount exceeds maximum supply"
    );

    return units.toString();
}

export async function preparePayment({
    privateKey,
    recipient,
    amount,
    fee = "0.00001",
    accountLookup = getAccount
}) {
    validateAddress(recipient);

    const sender = deriveV4AddressFromPublicKey(
        publicKeyHexFromPrivateKey(privateKey)
    );

    const amountUnits = parseGEN(amount);
    const feeUnits = parseGEN(fee);

    assert(BigInt(amountUnits) > 0n, "Amount must be positive");

    const account = await accountLookup(sender);

    assert.equal(account.online, true);
    assert.equal(account.chainId, "GENESIS-V4-TESTNET-1");
    assert.equal(account.address, sender);

    assert(
        Array.isArray(account.pendingNonces) &&
        account.pendingNonces.length === 0,
        "Wait for existing outgoing transactions"
    );

    assert(
        Number.isSafeInteger(account.confirmedNonce) &&
        account.confirmedNonce >= 0
    );

    assert(
        Number.isSafeInteger(account.nextNonce) &&
        account.nextNonce === account.confirmedNonce + 1,
        "No safe transaction nonce available"
    );

    assert.match(
        account.balanceUnits,
        /^(0|[1-9][0-9]*)$/
    );

    const required =
        BigInt(amountUnits) + BigInt(feeUnits);

    assert(
        required <= BigInt(account.balanceUnits),
        "Insufficient confirmed GEN balance"
    );

    return createV4SignedTransaction({
        privateKey,
        recipient,
        amountUnits,
        feeUnits,
        nonce: account.nextNonce
    });
}

function paymentPath(directory, address, nonce) {
    validateAddress(address);

    assert(
        Number.isSafeInteger(nonce) && nonce > 0,
        "Invalid payment nonce"
    );

    return path.join(
        directory,
        `${address}-${nonce}.json`
    );
}

export function savePayment(directory, transaction) {
    verifyTransaction(transaction);

    const filename = paymentPath(
        directory,
        transaction.sender,
        transaction.nonce
    );

    // Never create two payment records for one sender nonce.
    const fd = fs.openSync(filename, "wx", 0o600);

    try {
        fs.writeFileSync(
            fd,
            JSON.stringify(transaction, null, 2) + "\n"
        );

        fs.fsyncSync(fd);

    } finally {
        fs.closeSync(fd);
    }

    return {
        filename,
        txId: transactionId(transaction)
    };
}

export function loadPayment(directory, address, nonce) {
    const filename = paymentPath(
        directory,
        address,
        nonce
    );

    const info = fs.lstatSync(filename);

    assert(info.isFile());
    assert(!info.isSymbolicLink());
    assert.equal(info.mode & 0o077, 0);
    assert(info.size <= 8192);

    const tx = JSON.parse(
        fs.readFileSync(filename, "utf8")
    );

    verifyTransaction(tx);

    assert.equal(tx.sender, address);
    assert.equal(tx.nonce, nonce);

    return tx;
}

export async function broadcastPayment(
    transaction,
    baseURL = process.env.GENESIS_WALLET_BASE_URL ?? "http://127.0.0.1:8081"
) {
    verifyTransaction(transaction);

    const txId = transactionId(transaction);
    const base = walletBase(baseURL)

    try {
        const response = await fetch(
            new URL("/v1/transactions", base),
            {
                method: "POST",
                redirect: "error",
                signal: AbortSignal.timeout(5000),

                headers: {
                    "Content-Type": "application/json",
                    "X-Genesis-Wallet": "1", ...pilotAuthorization(base)
                },

                body: JSON.stringify(transaction)
            }
        );

        const reader = response.body.getReader();

        const chunks = [];
        let size = 0;

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;

                size += value.byteLength;

                assert(size <= 16384);

                chunks.push(Buffer.from(value));
            }

        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }

        const result = JSON.parse(
            Buffer.concat(chunks).toString("utf8")
        );

        if (
            response.status === 202 &&
            result.accepted === true &&
            result.txId === txId &&
            result.status === "PENDING"
        ) {
            return {
                status: "PENDING",
                txId
            };
        }

        if (
            response.status === 409 &&
            result.accepted === false &&
            result.txId === txId &&
            /^[A-Z0-9_]{1,80}$/.test(result.reason)
        ) {
            return {
                status: "REJECTED",
                txId,
                reason: result.reason
            };
        }

        return {
            status: "UNKNOWN",
            txId
        };

    } catch {
        // Never automatically create or send another payment.
        return {
            status: "UNKNOWN",
            txId
        };
    }
}
