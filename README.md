# GENESIS V4 Blockchain

An independently validating blockchain reader, encrypted wallet and gateway-based miner for the experimental GENESIS V4 testnet.

- Chain ID: `GENESIS-V4-TESTNET-1`
- Consensus: Proof-of-Work (SHA-256)
- Maximum supply: 21,000,000 GEN (8 decimal places)
- Bootstrap: fixed, pinned GENESIS testnet reader on TCP 44002

**Experimental public testnet.** Testnet GEN has no established monetary value. No external security audit has been completed. Public payments and gateway-based mining are available without pilot credentials.


## Official GENESIS Resources

- [Website](https://45.135.180.159)
- [Blockchain Explorer](https://45.135.180.159/explorer.html)
- [Android Wallet v0.4.0-alpha](https://github.com/Sardor00/genesis-node/releases/tag/wallet-v0.4.0-alpha)
- [Public Mining](https://45.135.180.159/#mining)
- [Independent Full Node](PUBLIC-TESTNET.md)
- [Telegram Channel](https://t.me/GenesisBlockchainOfficial)
- [Telegram Community](https://t.me/GenesisCommunityOfficial)

## Public Testnet Status

- Node release: v0.1.5-alpha
- Android wallet: v0.4.0-alpha
- Block subsidy: 25 GEN plus applicable fees
- Maximum testnet supply: 21,000,000 GEN
- Public peer endpoint: 45.135.180.159:44003
- Peer beta expiration: December 18, 2026, 09:50 UTC

Community testers are welcome.
Testnet GEN has no monetary value.
Independent security auditing remains pending.

## Legacy Reader Instructions

For the current independent full node, follow
[PUBLIC-TESTNET.md](PUBLIC-TESTNET.md).

## Requirements

Linux or Android Termux, Node.js >=26.13.0, npm, bash, GNU coreutils (realpath), tar and util-linux (flock). Install dependencies from the npm registry on a trusted connection. Run in a private, user-owned directory, not Android shared storage. On Termux install any missing tools using `pkg` (nodejs, coreutils, tar, util-linux); verify the actual Node version meets the requirement.

## Install and run

Extract the archive into a new directory, enter it, and run:

```sh
npm ci --ignore-scripts --no-audit --no-fund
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

- Fixed single bootstrap for the independent reader. Public wallet payments and gateway-based mining are supported. Autonomous public peer mining and block propagation remain under development.
- The reader serves periodically validated snapshots; it may lag production.
- Repeated full-history validation and the existing 100,000-block synchronization limit remain scalability constraints.
- Automatic retry applies only to recognized network/transient errors. Unclassified failures require inspection.
- Runtime dependencies are locked for reproducible installation.
- GENESIS is licensed under the MIT License.
- Runtime verification on Samsung Termux passed; external installation is pending.

## Development checks

`npm test` runs the node control-loop and public miner tests. Wallet regression tests are available through `cd wallet && npm test`. `npm run check` verifies application imports after installation. Neither replaces an end-to-end synchronization test or an external security audit.

## Repository documentation

- [Architecture and testnet parameters](docs/ARCHITECTURE.md)
- [Security and responsible reporting](SECURITY.md)
- [Release checklist](docs/RELEASE-CHECKLIST.md)
- [Changelog](CHANGELOG.md)

## License

[MIT License](LICENSE) — Copyright (c) 2026 Sardor00.

## December 2026 Performance Update

GENESIS V4 now supports incremental consensus replay,
verified-prefix block admission and optimized durable storage.

- 3.41x faster median block admission at 2,000 blocks.
- 6.81x faster median block admission at 10,000 blocks.
- 81/81 consolidated regression tests passed.
- Deployed on Samsung and VPS with authenticated network agreement.
- Existing flat storage remains the production default.
- The historical update specified activation at height 1941.

Measurements use synthetic blockchain histories.

See [Performance report](PERFORMANCE-2026-12-08.md).

Run the performance regression suite with:

    npm run test:performance

GENESIS V4 remains an experimental testnet.


## Public wallet and miner

GENESIS v0.1.3-alpha introduces credential-free wallet payments and gateway-based mining.

[Wallet and miner installation guide](docs/WALLET-AND-MINER.md)

## v0.1.4-alpha

Autonomous full-node mining and authenticated duplex
block synchronization have been demonstrated on the
live GENESIS V4 testnet.

See [v0.1.4-alpha release notes](RELEASE-v0.1.4-alpha.md).

The autonomous live deployment remains a controlled
trusted-peer pilot. Testnet GEN has no established
monetary value.

## GENESIS v0.1.5-alpha

Controlled public testnet preview.

- [Public node installation](PUBLIC-TESTNET.md)
- [Release notes](RELEASE-v0.1.5-alpha.md)
