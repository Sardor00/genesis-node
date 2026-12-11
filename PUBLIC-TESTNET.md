# GENESIS V4 Public Testnet

Software version: v0.1.5-alpha

Network: GENESIS-V4-TESTNET-1

## Requirements

- Node.js 26.13.0 or compatible newer runtime
- npm
- Bash
- OpenSSL
- Internet connectivity to the bootstrap endpoint

## Installation

From the released source directory:

    npm ci --ignore-scripts
    bash scripts/genesis-testnet.sh init

## Start an independent full node

    bash scripts/genesis-testnet.sh start

The node independently downloads and validates blocks.

Use a second terminal to inspect the node:

    bash scripts/genesis-testnet.sh status

Press Ctrl+C to stop the foreground node safely.

Restart using the same start command to resume synchronization.

## Local storage

Default directory:

    ~/.genesis-testnet-v4

Keep its private identities and TLS private key confidential.

The initializer refuses to overwrite an existing directory.

## Mining

After the node is synchronized, it may be started with a
valid testnet reward address as the second argument.

Mining is signal-triggered, not continuous by default.

The launcher prints the node PID. From another terminal,
SIGUSR2 requests a mining attempt.

## Bootstrap

Endpoint: 45.135.180.159:44003

The bootstrap certificate and peer identity are pinned.

Do not disable TLS verification.

## Alpha limitations

- Public access is subject to operator-controlled availability.
- One deployed bootstrap server is currently available.
- Unrestricted automatic peer discovery is not enabled.
- Public duplex transaction submission is not supported.
- Synchronization may encounter recoverable timeouts.
- Production capacity is limited.
- Independent external security auditing is outstanding.
- Testnet GEN has no established monetary value.

Do not use this experimental network to hold real funds.


## Public Beta Availability

Public peer access is scheduled until December 18,
2026, at 09:50 UTC unless extended.

Official website: https://45.135.180.159

Community: https://t.me/GenesisCommunityOfficial
