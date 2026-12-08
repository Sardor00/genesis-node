import { submitWalletTransaction } from "./genesis-v4-wallet-relay.mjs";
import { getAccountResponse } from "./genesis-v4-account-api.mjs";
import http from "node:http";

export function createExplorerHealthService(node, { port = 8081 } = {}) {
    let closing = false;

    const server = http.createServer((req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");

        res.setHeader(
            "Access-Control-Allow-Origin",
            "http://127.0.0.1:8080"
        );

        function send(status, body) {
            res.writeHead(status);
            res.end(JSON.stringify(body));
        }


        if (req.url === "/v1/transactions") {
            if (closing) {
                return send(503, {
                    accepted: false,
                    reason: "NODE_CLOSING"
                });
            }

            void submitWalletTransaction(
                node, req, send
            ).catch(() => {
                if (!res.headersSent) {
                    send(503, {
                        accepted: null,
                        reason: "SUBMISSION_OUTCOME_UNKNOWN"
                    });
                } else {
                    res.destroy();
                }
            });

            return;
        }

        if (req.method !== "GET") {
            res.setHeader("Allow", "GET");
            return send(405, {
                error: "Method not allowed"
            });
        }


        if (req.url.startsWith("/v1/accounts/")) {

            if (closing) {
                return send(503, {
                    online: false
                });
            }

            const address =
                req.url.slice("/v1/accounts/".length);

            const result =
                getAccountResponse(node, address);

            return send(result.status, result.body);
        }

        if (req.url !== "/v1/health") {

            return send(404, {
                error: "Not found"
            });
        }

        if (closing) {
            return send(503, {
                online: false
            });
        }

        try {
            const status = node.getStatus();

            return send(200, {
                online: true,
                chainId: status.chainId,
                height: status.height,
                blockCount: status.blockCount,
                tipHash: status.lastBlockHash,
                cumulativeWork: status.cumulativeWork,
                totalSupplyUnits: status.totalSupply,
                checkedAt: new Date().toISOString()
            });

        } catch {
            return send(503, {
                online: false,
                checkedAt: new Date().toISOString()
            });
        }
    });

    server.requestTimeout = 5000;
    server.headersTimeout = 5000;
    server.keepAliveTimeout = 2000;
    server.maxConnections = 32;

    return {
        listen() {
            return new Promise((resolve, reject) => {
                server.once("error", reject);

                server.listen(port, "127.0.0.1", () => {
                    server.removeListener("error", reject);
                    resolve(server.address());
                });
            });
        },

        close() {
            closing = true;

            return new Promise((resolve, reject) => {
                if (!server.listening) {
                    return resolve();
                }

                server.close(error => {
                    if (error) reject(error);
                    else resolve();
                });

                server.closeAllConnections();
            });
        }
    };
}
