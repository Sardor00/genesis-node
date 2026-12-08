import assert from "node:assert/strict";

import {
    validateAddress
} from "./genesis-v4-state.mjs";

const CHAIN_ID = "GENESIS-V4-TESTNET-1";

export function getAccountResponse(node, address) {

    try {
        validateAddress(address);
    } catch {
        return {
            status: 400,
            body: {
                error: "Invalid GENESIS address"
            }
        };
    }

    try {
        assert(node.initialized);
        assert(!node.recoveryRequired);
        assert(!node.pendingOrphanRecovery);

        const status = node.getStatus();
        const state = node.state;

        assert.equal(status.chainId, CHAIN_ID);

        assert(
            Number.isSafeInteger(status.height) &&
            status.height >= 0
        );

        assert.match(
            status.lastBlockHash,
            /^[0-9a-f]{64}$/
        );

        assert(state && state.balances);

        const balanceUnits =
            state.balances[address] ?? "0";

        const confirmedNonce =
            state.nonces?.[address] ?? 0;

        assert.equal(typeof balanceUnits, "string");

        assert.match(
            balanceUnits,
            /^(0|[1-9][0-9]*)$/
        );

        assert(
            Number.isSafeInteger(confirmedNonce) &&
            confirmedNonce >= 0
        );

        assert(node.mempool?.entries instanceof Map);

        const pendingNonces = [
            ...node.mempool.entries.values()
        ]
        .filter(entry => entry.tx.sender === address)
        .map(entry => entry.tx.nonce)
        .sort((a, b) => a - b);

        for (const nonce of pendingNonces) {
            assert(
                Number.isSafeInteger(nonce) &&
                nonce > confirmedNonce
            );
        }

        const nextNonce =
            pendingNonces.length === 0 &&
            confirmedNonce < Number.MAX_SAFE_INTEGER
                ? confirmedNonce + 1
                : null;

        return {
            status: 200,
            body: {
                online: true,
                chainId: CHAIN_ID,
                address,
                balanceUnits,
                confirmedNonce,
                pendingNonces,
                nextNonce,
                height: status.height,
                tipHash: status.lastBlockHash,
                checkedAt: new Date().toISOString()
            }
        };

    } catch {
        return {
            status: 503,
            body: {
                online: false,
                error: "Account state unavailable"
            }
        };
    }
}
