import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

import {
    parseGEN,
    preparePayment,
    savePayment,
    loadPayment,
    broadcastPayment
} from "../engine/payment.mjs";

import {
    deriveV4AddressFromPublicKey,
    publicKeyHexFromPrivateKey
} from "../engine/genesis-v4-wallet-transaction.mjs";

import {
    verifyTransaction,
    transactionId
} from "../engine/genesis-v4-transaction.mjs";

const alice = crypto.generateKeyPairSync("ed25519");
const bob = crypto.generateKeyPairSync("ed25519");

function address(keys) {
    return deriveV4AddressFromPublicKey(
        publicKeyHexFromPrivateKey(keys.privateKey)
    );
}

function account(overrides = {}) {
    return {
        online: true,
        chainId: "GENESIS-V4-TESTNET-1",
        address: address(alice),
        balanceUnits: "2500000000",
        confirmedNonce: 0,
        nextNonce: 1,
        pendingNonces: [],
        ...overrides
    };
}

function prepare(overrides = {}) {
    return preparePayment({
        privateKey: alice.privateKey,
        recipient: address(bob),
        amount: "1.25",
        fee: "0.00001",
        accountLookup: async () => account(),
        ...overrides
    });
}

async function withServer(status, result, callback) {
    const server = http.createServer((req, res) => {
        req.resume();

        req.on("end", () => {
            res.writeHead(status, {
                "Content-Type": "application/json"
            });

            res.end(JSON.stringify(result));
        });
    });

    try {
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });

        await callback(
            `http://127.0.0.1:${server.address().port}`
        );

    } finally {
        server.closeAllConnections();

        await new Promise(resolve => server.close(resolve));
    }
}

test("GEN payment amount conversion is exact", () => {
    assert.equal(parseGEN("1.25"), "125000000");
    assert.equal(parseGEN("0.00000001"), "1");
    assert.equal(parseGEN("0.00001"), "1000");
    assert.equal(parseGEN("21000000"), "2100000000000000");

    for (const value of [
        "-1", "1e3", "1.000000001",
        "21000001", "NaN", "01"
    ]) {
        assert.throws(() => parseGEN(value));
    }

    console.log("PASS: Exact payment amount conversion");
});

test("Wallet prepares valid signed payment", async () => {
    const tx = await prepare();

    assert.equal(tx.sender, address(alice));
    assert.equal(tx.recipient, address(bob));
    assert.equal(tx.amountUnits, "125000000");
    assert.equal(tx.feeUnits, "1000");
    assert.equal(tx.nonce, 1);
    assert.equal(verifyTransaction(tx), true);

    console.log("PASS: Valid signed payment");
});

test("Insufficient balance including fee is rejected", async () => {
    await assert.rejects(
        () => prepare({
            accountLookup: async () => account({
                balanceUnits: "125000000"
            })
        }),
        /Insufficient confirmed GEN balance/
    );

    console.log("PASS: Overspending protection");
});

test("Pending payment prevents nonce reuse", async () => {
    await assert.rejects(
        () => prepare({
            accountLookup: async () => account({
                pendingNonces: [1],
                nextNonce: null
            })
        })
    );

    console.log("PASS: Pending payment protection");
});

test("Signed payment persists without overwrite", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "genesis-payment-")
    );

    try {
        const tx = await prepare();

        const saved = savePayment(directory, tx);

        assert.equal(saved.txId, transactionId(tx));

        assert.deepEqual(
            loadPayment(directory, tx.sender, tx.nonce),
            tx
        );

        assert.throws(
            () => savePayment(directory, tx),
            { code: "EEXIST" }
        );

        assert.equal(
            fs.statSync(saved.filename).mode & 0o777,
            0o600
        );

        console.log("PASS: Persistent payment outbox");
        console.log("PASS: Sender nonce overwrite protection");

    } finally {
        fs.rmSync(directory, {
            recursive: true,
            force: true
        });
    }
});

test("Accepted payment is pending, not confirmed", async () => {
    const tx = await prepare();

    await withServer(202, {
        accepted: true,
        txId: transactionId(tx),
        status: "PENDING"
    }, async base => {
        const result = await broadcastPayment(tx, base);

        assert.equal(result.status, "PENDING");
    });

    console.log("PASS: Pending submission recognized");
});

test("Rejected payment is distinguished", async () => {
    const tx = await prepare();

    await withServer(409, {
        accepted: false,
        txId: transactionId(tx),
        reason: "NONCE_TOO_LOW"
    }, async base => {
        const result = await broadcastPayment(tx, base);

        assert.equal(result.status, "REJECTED");
        assert.equal(result.reason, "NONCE_TOO_LOW");
    });

    console.log("PASS: Rejected payment recognized");
});

test("Uncertain response never reports successful payment", async () => {
    const tx = await prepare();

    await withServer(503, {
        accepted: null
    }, async base => {
        const result = await broadcastPayment(tx, base);

        assert.equal(result.status, "UNKNOWN");
    });

    await withServer(202, {
        accepted: true,
        txId: "0".repeat(64),
        status: "PENDING"
    }, async base => {
        const result = await broadcastPayment(tx, base);

        assert.equal(result.status, "UNKNOWN");
    });

    console.log("PASS: Unknown outcome protection");
    console.log("PASS: Transaction ID mismatch protection");
});
