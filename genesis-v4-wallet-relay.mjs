import {
    verifyTransaction,
    transactionId
} from "./genesis-v4-transaction.mjs";

const MAX_BODY_BYTES = 8192;

export async function submitWalletTransaction(
    node,
    req,
    send
) {
    if (req.method !== "POST") {
        return send(405, {
            accepted: false,
            reason: "METHOD_NOT_ALLOWED"
        });
    }

    // Local CLI clients only. Reject browser-origin requests.
    if (
        req.headers.origin !== undefined ||
        req.headers["x-genesis-wallet"] !== "1" ||
        !/^127\.0\.0\.1(?::\d+)?$/.test(
            req.headers.host ?? ""
        )
    ) {
        return send(403, {
            accepted: false,
            reason: "FORBIDDEN_CLIENT"
        });
    }

    if (
        req.headers["content-type"] !== "application/json"
    ) {
        return send(415, {
            accepted: false,
            reason: "INVALID_CONTENT_TYPE"
        });
    }

    const length = req.headers["content-length"];

    if (
        typeof length !== "string" ||
        !/^\d+$/.test(length)
    ) {
        return send(411, {
            accepted: false,
            reason: "CONTENT_LENGTH_REQUIRED"
        });
    }

    if (
        !Number.isSafeInteger(Number(length)) ||
        Number(length) > MAX_BODY_BYTES
    ) {
        return send(413, {
            accepted: false,
            reason: "BODY_TOO_LARGE"
        });
    }

    if (
        !node.initialized ||
        node.recoveryRequired ||
        node.pendingOrphanRecovery
    ) {
        return send(503, {
            accepted: false,
            reason: "NODE_UNAVAILABLE"
        });
    }

    let transaction;
    let txId;

    try {
        const chunks = [];
        let size = 0;

        for await (const chunk of req) {
            size += chunk.length;

            if (size > MAX_BODY_BYTES) {
                throw new Error("Request too large");
            }

            chunks.push(chunk);
        }

        if (size !== Number(length)) {
            throw new Error("Body length mismatch");
        }

        transaction = JSON.parse(
            Buffer.concat(chunks).toString("utf8")
        );

        verifyTransaction(transaction);

        txId = transactionId(transaction);

    } catch {
        return send(400, {
            accepted: false,
            reason: "INVALID_TRANSACTION"
        });
    }

    try {
        const result =
            node.submitTransaction(transaction);

        if (result.accepted === true) {

            if (result.id !== txId) {
                throw new Error("Transaction ID mismatch");
            }

            return send(202, {
                accepted: true,
                txId,
                status: "PENDING"
            });
        }

        if (result.accepted !== false) {
            throw new Error("Unknown admission result");
        }

        const reason =
            typeof result.reason === "string" &&
            /^[A-Z0-9_]{1,80}$/.test(result.reason)
                ? result.reason
                : "TRANSACTION_REJECTED";

        return send(409, {
            accepted: false,
            txId,
            reason
        });

    } catch {
        return send(503, {
            accepted: null,
            txId,
            reason: "SUBMISSION_OUTCOME_UNKNOWN"
        });
    }
}
