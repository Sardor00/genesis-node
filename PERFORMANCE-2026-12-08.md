# GENESIS V4 Performance Update

Release date: 2026-12-08

Network: GENESIS-V4-TESTNET-1
Protocol version: 4
Maximum supply: 21,000,000 GEN

## Improvements

- Incremental difficulty calculation
- Incremental historical consensus replay
- Verified-prefix block admission
- Incremental cumulative work accounting
- Reduced historical storage reads
- Consolidated durable storage barriers
- Backward-compatible flat storage
- Experimental chunked indexing
- Read-only explorer storage compatibility

## Measured performance

Samsung S23+, synthetic blockchain histories,
six measured persistent commits per configuration.

| Height | Original | Optimized flat | Speedup |
|---|---:|---:|---:|
| 2,000 | 892.56 ms | 262.07 ms | 3.41x |
| 10,000 | 9335.00 ms | 1370.91 ms | 6.81x |

At 10,000 blocks, median commit latency fell
by approximately 85.3%.

Both benchmark configurations preserved exact
independent consensus parity.

These are synthetic benchmark measurements,
not guaranteed production throughput.

## Validation

- 81/81 consolidated regression tests passed.
- Samsung and VPS deployments completed.
- Authenticated network agreement verified
  at height 1575.
- Consensus and monetary fingerprints preserved.
- Existing blockchain history preserved.
- Flat storage remains the production default.

## Scheduled consensus activation

Activation height: 1941.

The release is deployed, but live post-activation
verification remains pending.

GENESIS V4 remains an experimental testnet.
This release is not a mainnet security certification.

## Public internet verification

The upgraded public GENESIS V4 node was successfully
authenticated and synchronized from an independent
Android Termux client.

- Starting height: 1574
- Verified final height: 1585
- Downloaded blocks: 11
- Cumulative work: 29520
- Issued supply: 39169 GEN
- Independent consensus verification: PASS
- TLS authentication: PASS
- Clean shutdown: PASS
- Original network identity preserved.
- Original genesis and blockchain history preserved.
- Normal reorganization limit preserved.

This is a verified testnet milestone, not a mainnet launch.
