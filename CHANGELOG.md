# Changelog

## v0.1.3-alpha

- Public encrypted wallet distribution.
- Configurable permissionless HTTPS miner.
- Credential-free payment broadcasting.
- Configurable trusted HTTPS endpoints.
- 42 passing wallet regression tests.
- 6 passing public miner tests.
- No consensus changes.


## 0.1.1-alpha — controlled testing candidate

- Continuous catchup with a 30-second poll after synchronization.
- Automatic reconnection for recognized temporary network failures with 1–60 second exponential backoff; existing verified ledger is reused.
- Optional one-shot mode and graceful SIGINT/SIGTERM cleanup.
- Each batch checks its own remote target rather than a single fixed initial height; claimed monetary supply is checked when the batch reaches that target.
- Bootstrap certificate validity and private state directory checks.
- Eight dependency-free synchronization-loop tests and updated installation instructions.
- Existing chain ID, consensus, genesis, cryptographic authentication and storage implementation preserved.

Validation performed in the packaging environment: eight mocked control-loop tests, JavaScript syntax checks, shell syntax check. Full runtime imports and live connectivity were not tested here due to the unavailable required Node runtime and npm dependencies. Dependency lockfile and license selection remain pending.

## Performance update - 2026-12-08

- Incremental difficulty and consensus validation.
- Verified-prefix block admission.
- Optimized persistent storage commits.
- Experimental chunked indexing.
- Read-only explorer compatibility.
- 81 passing consolidated regression tests.
- Existing blockchain history preserved.
- Production deployment verified at height 1575.

## v0.1.4-alpha

- Independent full-node mining integration.
- Authenticated bidirectional block synchronization.
- Autonomous block announcements and recovery.
- Bounded duplex requests and synchronization.
- Verified live autonomous mining at block 1996.
- Existing consensus rules preserved.
- Controlled trusted-peer admission retained.
