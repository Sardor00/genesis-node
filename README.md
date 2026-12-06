# GENESIS Node v0.1.1-alpha

An independently validating, read-only client for the experimental GENESIS V4 testnet.

- Chain ID: `GENESIS-V4-TESTNET-1`
- Consensus: Proof-of-Work (SHA-256)
- Maximum supply: 21,000,000 GEN (8 decimal places)
- Bootstrap: fixed, pinned GENESIS testnet reader on TCP 44002

**Controlled developer preview only.** Testnet GEN is not a financial asset. No external audit has been completed. The server currently allows authorized source IPs only; contact the operator before attempting external connectivity. The bootstrap is not an unrestricted public peer network.

## Requirements

Linux or Android Termux, Node.js >=26.13.0, npm, bash, GNU coreutils (realpath), tar and util-linux (flock). Install dependencies from the npm registry on a trusted connection. Run in a private, user-owned directory, not Android shared storage. On Termux install any missing tools using `pkg` (nodejs, coreutils, tar, util-linux); verify the actual Node version meets the requirement.

## Install and run

Extract the archive into a new directory, enter it, and run:

```sh
npm install --ignore-scripts --no-audit --no-fund
npm test
npm run check
bash start.sh
```

The default state directory is `$HOME/.genesis-node-alpha`. It is compatible with the preceding release. To reuse a different existing **independent** client ledger, specify the absolute state directory:

```sh
bash start.sh /absolute/path/to/independent-state
```

Do not point this client at a running production node's state. Stop any earlier client before reusing its ledger. The state directory and ledger subdirectory must be private (0700). The launcher and existing storage engine use exclusive process locks. Stop with Ctrl+C; downloaded, committed blocks remain on disk.

Continuous mode downloads missing blocks in batches, checks for new blocks every 30 seconds after catching up, and retries recognized temporary network failures with exponential backoff (1–60 seconds). A single catchup with no automatic retries is also available:

```sh
bash start.sh --once
# or: bash start.sh /absolute/path/to/independent-state --once
```

## Trust and safety

The client independently validates downloaded history before committing blocks. TLS 1.3, exact IP and certificate pinning, and GENESIS peer identity authentication remain enabled. The historical bundled signed advertisement is used only as a pinned bootstrap record, not as a current discovery advertisement. The certificate must currently be valid; rotation requires a trusted updated release. The client uses an ephemeral peer identity for each process, not a wallet key.

Conflicting or behind remote history, malformed responses, invalid consensus, certificate/identity errors, and local storage errors stop synchronization for operator review. No automatic fork recovery is enabled in this launcher. Never erase your ledger merely to resolve a conflict.

## Known limitations

- Fixed single bootstrap; no permissionless discovery, public inbound node, mining, wallet or transaction submission interface.
- The reader serves periodically validated snapshots; it may lag production.
- Repeated full-history validation and the existing 100,000-block synchronization limit remain scalability constraints.
- Automatic retry applies only to recognized network/transient errors. Unclassified failures require inspection.
- The package contains exact dependency versions but no registry-generated lockfile yet. The maintainer should generate, review and publish a lockfile before broader distribution.
- No license has been authorized by the maintainer; the package is marked UNLICENSED pending that decision. This archive is for private review and controlled testing, not an open-source release grant.
- Full runtime verification on Node.js 26.13.0 and independent external installation are pending.

## Development checks

`npm test` runs dependency-free control-loop unit tests (mock connections and batch results). `npm run check` verifies application imports after installation. Neither replaces an end-to-end synchronization test or an external security audit.

## Repository documentation

- [Architecture and testnet parameters](docs/ARCHITECTURE.md)
- [Security and responsible reporting](SECURITY.md)
- [Release checklist](docs/RELEASE-CHECKLIST.md)
- [Changelog](CHANGELOG.md)
