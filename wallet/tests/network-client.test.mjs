import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

import {
    getAccount,
    formatGEN
} from "../engine/network-client.mjs";

import {
    deriveV4AddressFromPublicKey,
    publicKeyHexFromPrivateKey
} from "../engine/genesis-v4-wallet-transaction.mjs";

const { privateKey } =
    crypto.generateKeyPairSync("ed25519");

const address = deriveV4AddressFromPublicKey(
    publicKeyHexFromPrivateKey(privateKey)
);

function fixture() {
    return {
        online: true,
        chainId: "GENESIS-V4-TESTNET-1",
        address,
        balanceUnits: "2500000000",
        confirmedNonce: 3,
        pendingNonces: [],
        nextNonce: 4,
        height: 1203,
        tipHash: "a".repeat(64)
    };
}

async function withServer(body, status, callback) {

    const server = http.createServer((req, res) => {
        res.writeHead(status, {
            "Content-Type": "application/json"
        });

        res.end(JSON.stringify(body));
    });

    try {
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });

        const base =
            `http://127.0.0.1:${server.address().port}`;

        await callback(base);

    } finally {
        server.closeAllConnections();

        await new Promise(resolve =>
            server.close(resolve)
        );
    }
}

test("Exact GEN decimal formatting", () => {

    assert.equal(formatGEN("0"), "0.00000000");

    assert.equal(formatGEN("1"), "0.00000001");

    assert.equal(
        formatGEN("100000000"),
        "1.00000000"
    );

    assert.equal(
        formatGEN("2500000000"),
        "25.00000000"
    );

    assert.equal(
        formatGEN("2100000000000000"),
        "21000000.00000000"
    );

    assert.throws(() => formatGEN("-1"));
    assert.throws(() => formatGEN("1.5"));
    assert.throws(() => formatGEN("2100000000000001"));

    console.log("PASS: Exact monetary formatting");
});

test("Network client reads valid account", async () => {

    await withServer(fixture(), 200, async base => {

        const account = await getAccount(address, base);

        assert.equal(account.balanceGEN, "25.00000000");
        assert.equal(account.nextNonce, 4);
        assert.equal(account.height, 1203);

        console.log("PASS: Account network integration");
    });
});

test("Network client rejects wrong blockchain", async () => {

    const data = fixture();
    data.chainId = "UNKNOWN-CHAIN";

    await withServer(data, 200, async base => {

        await assert.rejects(
            () => getAccount(address, base)
        );

        console.log("PASS: Wrong network rejected");
    });
});

test("Network client rejects wrong account identity", async () => {

    const data = fixture();
    data.address = "TGEN4" + "A".repeat(48);

    await withServer(data, 200, async base => {

        await assert.rejects(
            () => getAccount(address, base)
        );

        console.log("PASS: Wrong account rejected");
    });
});

test("Pending nonce safety enforced", async () => {

    const data = fixture();

    data.pendingNonces = [4];
    data.nextNonce = null;

    await withServer(data, 200, async base => {

        const account = await getAccount(address, base);

        assert.equal(account.nextNonce, null);
    });

    data.nextNonce = 5;

    await withServer(data, 200, async base => {

        await assert.rejects(
            () => getAccount(address, base)
        );
    });

    console.log("PASS: Pending nonce safety");
});

test("Unavailable API does not report zero balance", async () => {

    await withServer(
        { online: false },
        503,
        async base => {

            await assert.rejects(
                () => getAccount(address, base),
                /HTTP 503/
            );
        }
    );

    console.log("PASS: Offline API handled safely");
});

test("Non-local HTTP endpoints rejected", async () => {

    await assert.rejects(
        () => getAccount(
            address,
            "http://example.invalid"
        )
    );

    console.log("PASS: Local endpoint restriction");
});
