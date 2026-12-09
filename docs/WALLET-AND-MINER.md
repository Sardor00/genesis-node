# GENESIS Wallet and Miner

Software release: v0.1.3-alpha
Network: GENESIS-V4-TESTNET-1

## Requirements

- Node.js and npm
- Bash
- Internet connection for live operations

Tested on Android Termux with Node.js 26.
Other platforms have not yet been fully verified.

## Installation

Clone the official repository:

    git clone https://github.com/Sardor00/genesis-node.git
    cd genesis-node
    npm ci

Install dependencies from the repository root.

## Start the wallet

    bash wallet/wallet.sh

Select option 1 to create an encrypted wallet.

Select option 3 to display its public address.

Use a strong unique password and keep an encrypted
backup outside the installation directory.

Wallet data is stored in wallet/wallet-data.
Preserve this directory before replacing the software.

Never share private keys or passwords.

## Mine GEN

Run the miner with your own wallet address:

    node genesis-public-miner.mjs YOUR_WALLET_ADDRESS

Replace YOUR_WALLET_ADDRESS with your actual TGEN4 address.

The miner requests one mining job, calculates proof-of-work
locally and submits the solution to the public gateway.

No account registration or pilot token is required.

The miner attempts one block per invocation.
A mining reward is not guaranteed.

The current block subsidy is 25 GEN plus transaction fees,
subject to the network monetary rules.

## Send GEN

1. Open the wallet.
2. Select option 7 to check your confirmed balance.
3. Select option 8 to prepare a payment.
4. Enter the recipient, amount and fee.
5. Review the details and confirm signing.
6. Select option 9 to broadcast the saved payment.

A pending payment is not a confirmed payment.

If the submission outcome is UNKNOWN, inspect the blockchain
before attempting another payment.

## Network configuration

Default public HTTPS endpoint:

    https://reef-commit-jumping-nowhere.trycloudflare.com

To configure the wallet endpoint:

    GENESIS_WALLET_BASE_URL=https://YOUR_TRUSTED_ENDPOINT bash wallet/wallet.sh

To configure the miner endpoint:

    node genesis-public-miner.mjs YOUR_WALLET_ADDRESS https://YOUR_TRUSTED_ENDPOINT

The current Cloudflare Quick Tunnel address is temporary.

Use only trusted endpoints. Remote servers can misreport
balances, transaction status and mining work.

Independently verify important blockchain activity.

## Testing

From the repository root:

    node --test test/public-miner-release.test.mjs

For the wallet:

    cd wallet
    npm test

## Testnet limitations

GENESIS is experimental software.

GEN is a testnet token with no established monetary value.

Mining currently uses a centralized work gateway.

Independent blockchain synchronization is supported,
but fully autonomous public mining and block propagation
remain under development.

The network is not ready for production financial use.
