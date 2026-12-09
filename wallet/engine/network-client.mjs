import {walletBase} from "./endpoint.mjs"
import assert from "node:assert/strict";

import {
    validateAddress
} from "../integration/genesis-v4-state.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";
const MAX_SUPPLY = 2100000000000000n;
const UNITS_PER_GEN = 100000000n;

export function formatGEN(units) {

    assert.equal(typeof units, "string");

    assert.match(
        units,
        /^(0|[1-9][0-9]*)$/
    );

    const amount = BigInt(units);

    assert(amount <= MAX_SUPPLY);

    const whole = amount / UNITS_PER_GEN;

    const fraction =
        (amount % UNITS_PER_GEN)
        .toString()
        .padStart(8, "0");

    return `${whole}.${fraction}`;
}

export async function getAccount(
    address,
    baseURL = process.env.GENESIS_WALLET_BASE_URL ?? "http://127.0.0.1:8081"
) {

    validateAddress(address);

    const base = walletBase(baseURL)

    const endpoint = new URL(
        `/v1/accounts/${address}`,
        base
    );

    const response = await fetch(endpoint, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        headers: {
            Accept: "application/json"
        }
    });

    if (!response.ok) {
        await response.body?.cancel();
        throw new Error(
            `Account API unavailable: HTTP ${response.status}`
        );
    }

    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();

            if (done) break;

            size += value.byteLength;

            assert(
                size <= 65536,
                "Account response too large"
            );

            chunks.push(Buffer.from(value));
        }
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }

    const data = JSON.parse(
        Buffer.concat(chunks).toString("utf8")
    );

    assert.equal(data.online, true);
    assert.equal(data.chainId, CHAIN_ID);
    assert.equal(data.address, address);

    assert.equal(typeof data.balanceUnits, "string");

    assert.match(
        data.balanceUnits,
        /^(0|[1-9][0-9]*)$/
    );

    assert(BigInt(data.balanceUnits) <= MAX_SUPPLY);

    assert(
        Number.isSafeInteger(data.confirmedNonce) &&
        data.confirmedNonce >= 0
    );

    assert(Array.isArray(data.pendingNonces));

    let previous = data.confirmedNonce;

    for (const nonce of data.pendingNonces) {
        assert(Number.isSafeInteger(nonce));
        assert(nonce > previous);
        previous = nonce;
    }

    const expectedNonce =
        data.pendingNonces.length === 0 &&
        data.confirmedNonce < Number.MAX_SAFE_INTEGER
            ? data.confirmedNonce + 1
            : null;

    assert.equal(data.nextNonce, expectedNonce);

    assert(
        Number.isSafeInteger(data.height) &&
        data.height >= 0
    );

    assert.match(
        data.tipHash,
        /^[0-9a-f]{64}$/
    );

    return {
        ...data,
        balanceGEN: formatGEN(data.balanceUnits)
    };
}
