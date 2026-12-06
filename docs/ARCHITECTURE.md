# Architecture — GENESIS Node v0.1.1-alpha

This repository is the controlled testnet reader, not the production VPS deployment or a complete mining node distribution.

## Data flow

1. `start.sh` prepares a private state directory and takes an exclusive process lock.
2. `live-internet-sync.mjs` loads the frozen genesis and pinned bootstrap identity and initializes the persistent ledger.
3. `genesis-v4-secure-peer-transport.mjs` authenticates the peer using TLS 1.3 and Ed25519 peer authentication. `genesis-v4-secure-peer-rpc.mjs` handles framed requests.
4. `genesis-v4-incremental-sync.mjs` obtains remote status and missing blocks. `genesis-v4-chain-validation.mjs` verifies candidate history, including proof-of-work, difficulty, transaction execution and chainwork.
5. `genesis-v4-independent-ledger.mjs`, `genesis-v4-node.mjs` and `genesis-v4-generation-storage.mjs` manage verified commits and persisted history.
6. `sync-loop.mjs` handles polling and bounded reconnection. Conflicting histories stop the client for operator review.

## Testnet parameters

| Parameter | Value |
| --- | --- |
| Chain ID | GENESIS-V4-TESTNET-1 |
| Hash algorithm | SHA-256 |
| Maximum supply | 21,000,000 GEN |
| Atomic units per GEN | 100,000,000 |
| Subsidy at heights 1–19 | 1 GEN |
| Subsidy beginning at height 20 | 25 GEN, subject to halving and cap |
| Halving interval | 420,000 blocks from activation |
| Target block interval | 300,000 ms |
| Difficulty range | 4–20 bits |
| Canonical public peer port | 4002 |
| Controlled read-only bootstrap port | 44002 |

These are experimental parameters, not mainnet economic-security guarantees. The current reader is a single pinned, access-restricted endpoint serving snapshots. Consensus and storage components are included, but the launcher does not provide mining, wallet operations, transaction submission, or automatic fork recovery.
