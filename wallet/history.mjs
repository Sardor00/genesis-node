import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

import {
    verifyTransaction,
    transactionId
} from "./engine/genesis-v4-transaction.mjs";

import {
    getAccount,
    formatGEN
} from "./engine/network-client.mjs";

const DATA = path.join(
    process.env.HOME,
    "genesis-v4-deploy-stage/live-explorer-test-data"
);

const POINTER = path.join(
    DATA,
    "active-generation.json"
);

function readJson(filename) {
    return JSON.parse(
        fs.readFileSync(filename, "utf8")
    );
}

function walk(value, callback) {
    if (!value || typeof value !== "object") return;

    callback(value);

    for (const child of Object.values(value)) {
        walk(child, callback);
    }
}

export async function getHistory(address) {
    for (let attempt = 0; attempt < 5; attempt++) {

        const snapshot = fs.readFileSync(
            POINTER, "utf8"
        );

        try {
            const account = await getAccount(address);

            const pointer = JSON.parse(snapshot).payload;

            assert.match(
                pointer.generationId,
                /^[0-9]+-[0-9]+-[0-9a-f]+$/
            );

            const manifest = readJson(path.join(
                DATA,
                "generations",
                pointer.generationId,
                "manifest.json"
            ));

            assert.equal(
                manifest.checksum,
                pointer.manifestChecksum
            );

            const hashes = new Set();

            walk(manifest.payload, value => {
                if (
                    typeof value.blockHash === "string" &&
                    /^[0-9a-f]{64}$/.test(value.blockHash)
                ) {
                    hashes.add(value.blockHash);
                }
            });

            assert.equal(
                hashes.size,
                account.height + 1,
                "Account and manifest height mismatch"
            );

            const transactions = [];
            const seen = new Set();

            let hash = account.tipHash;

            for (
                let height = account.height;
                height >= 0;
                height--
            ) {
                assert(
                    hashes.delete(hash),
                    "Invalid active chain reference"
                );

                const record = readJson(path.join(
                    DATA,
                    "objects",
                    hash + ".json"
                ));

                let block;

                walk(record, value => {
                    if (
                        value.blockHash === hash &&
                        value.header?.index === height
                    ) {
                        block = value;
                    }
                });

                assert(block, "Block object not found");

                if (height > 0) {
                    assert(
                        Array.isArray(block.transactions),
                        "Unexpected block transaction structure"
                    );

                    walk(block.transactions, tx => {
                        if (
                            typeof tx.signature !== "string" ||
                            (
                                tx.sender !== address &&
                                tx.recipient !== address
                            )
                        ) return;

                        verifyTransaction(tx);

                        const id = transactionId(tx);

                        assert(
                            !seen.has(id),
                            "Duplicate confirmed transaction"
                        );

                        seen.add(id);

                        const direction =
                            tx.sender === address &&
                            tx.recipient === address
                                ? "SELF"
                                : tx.sender === address
                                    ? "SENT"
                                    : "RECEIVED";

                        transactions.push({
                            txId: id,
                            direction,
                            sender: tx.sender,
                            recipient: tx.recipient,
                            amountUnits: tx.amountUnits,
                            feeUnits: tx.feeUnits,
                            nonce: tx.nonce,
                            timestamp: tx.timestamp,
                            height,
                            blockHash: hash,
                            confirmations:
                                account.height - height + 1
                        });
                    });
                }

                hash = block.header.previousHash;
            }

            assert.equal(hashes.size, 0);

            if (
                fs.readFileSync(POINTER, "utf8") !== snapshot
            ) continue;

            return {
                account,
                transactions
            };

        } catch (error) {
            if (
                fs.readFileSync(POINTER, "utf8") !== snapshot
            ) continue;

            throw error;
        }
    }

    throw new Error("Could not read stable blockchain snapshot");
}

async function main() {
    const address = process.argv[2];

    assert(
        address,
        "Usage: node history.mjs ADDRESS"
    );

    const { account, transactions } =
        await getHistory(address);

    console.log("===== GENESIS TRANSACTION HISTORY =====");

    console.log("Address:", address);
    console.log(
        "Balance:",
        formatGEN(account.balanceUnits),
        "GEN"
    );

    console.log("Block height:", account.height);
    console.log("Confirmed nonce:", account.confirmedNonce);
    console.log("Pending outgoing:", account.pendingNonces);
    console.log("Confirmed transfers:", transactions.length);

    for (const tx of transactions) {

        console.log();
        console.log("----------------------------------------");

        console.log("Type:", tx.direction);
        console.log("Status: CONFIRMED");

        console.log(
            "Amount:",
            formatGEN(tx.amountUnits),
            "GEN"
        );

        console.log(
            "Network fee:",
            formatGEN(tx.feeUnits),
            "GEN"
        );

        console.log("Sender:", tx.sender);
        console.log("Recipient:", tx.recipient);
        console.log("Nonce:", tx.nonce);
        console.log("Transaction ID:", tx.txId);
        console.log("Block:", tx.height);
        console.log("Confirmations:", tx.confirmations);

        console.log(
            "Signed at:",
            new Date(tx.timestamp).toISOString()
        );
    }

    console.log();
    console.log("===== HISTORY COMPLETE =====");
}

if (
    process.argv[1] &&
    path.resolve(process.argv[1]) ===
        path.resolve(import.meta.filename)
) {
    main().catch(error => {
        console.error("STOP:", error.message);
        process.exitCode = 1;
    });
}
