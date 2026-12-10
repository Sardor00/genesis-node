# GENESIS v0.1.5-alpha

Released: December 10, 2026

Network: GENESIS-V4-TESTNET-1

## Highlights

- Permissionless authenticated duplex networking.
- Direct TLS 1.3 internet connectivity.
- Ed25519 peer authentication.
- Public IPv4 certificate pinning.
- Multi-peer block forwarding.
- Automatic configured bootstrap failover.
- Connection, bandwidth and RPC resource limits.
- Detailed connection failure diagnostics.
- Simplified independent node installation.
- Persistent synchronization recovery.

## Live verification

Independent Samsung full node synchronization
and direct internet mining were verified.

Block 2098 was independently mined and accepted
by the production blockchain without an SSH tunnel
or centralized mining gateway.

Block hash:

0bfd66512621ec098b3df32e1211bb8aaa452d703433807402bfcc2c1f1bbafc

The independent consensus verifier confirmed the
25 GEN block reward.

A fresh node reconstructed blockchain history
from genesis and reached block 2145.

The exact historical hash at block 2142 was verified.

## Installation

See PUBLIC-TESTNET.md.

## Limitations

This release is a controlled testnet preview.

Bootstrap availability remains operator-controlled.

Only one deployed bootstrap server is available.

Unrestricted automatic peer discovery and public
duplex transaction submission remain unavailable.

Synchronization can encounter recoverable timeouts.

Concurrent-user production capacity has not been
fully established.

Independent external security auditing remains
outstanding.

Testnet GEN has no established monetary value.

Do not use this experimental network to hold
real funds.

## Consensus compatibility

The existing blockchain consensus, monetary state,
difficulty rules and independent verifier are unchanged.

No blockchain reset or migration is required.
