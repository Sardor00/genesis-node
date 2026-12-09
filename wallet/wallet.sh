#!/usr/bin/env bash

set +x
set -uo pipefail
umask 077

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

unset GENESIS_WALLET_DATA_DIR
export GENESIS_WALLET_BASE_URL="${GENESIS_WALLET_BASE_URL:-https://reef-commit-jumping-nowhere.trycloudflare.com}"

trap 'unset password confirmation; exit 130' INT TERM

if [[ ! -t 0 || ! -t 1 ]]; then
    echo "An interactive terminal is required."
    exit 1
fi

ask_password() {
    password=""
    IFS= read -r -s -p "Password: " password
    local result=$?
    printf '\n'
    return "$result"
}

run_secret() {
    printf '%s\n' "$password" |
        node "$ROOT/cli.mjs" "$@"

    local result=$?
    unset password confirmation
    return "$result"
}

while true; do

    echo
    echo "=================================="
    echo "       GENESIS WALLET V1"
    echo "       V4 TESTNET"
    echo "=================================="
    echo "1. Create new wallet"
    echo "2. List wallets"
    echo "3. Show wallet address"
    echo "4. Unlock and verify wallet"
    echo "5. Create encrypted backup"
    echo "6. Restore encrypted wallet"
    echo "7. Check live balance"
    echo "8. Prepare GEN payment"
    echo "9. Broadcast signed payment"
    echo "10. Inspect saved payment"
    echo "0. Exit"
    echo "=================================="

    IFS= read -r -p "Select option: " option || exit 0
    echo

    case "$option" in

        1)
            IFS= read -r -p "Wallet name: " name || break

            echo "Use a strong, unique password."

            ask_password || break

            IFS= read -r -s -p \
                "Confirm password: " confirmation || break

            echo

            if [[ "$password" != "$confirmation" ]]; then
                echo "Passwords do not match."
                unset password confirmation
                continue
            fi

            run_secret create "$name"
            ;;

        2)
            node "$ROOT/cli.mjs" list
            ;;

        3)
            IFS= read -r -p "Wallet name: " name || break
            node "$ROOT/cli.mjs" address "$name"
            ;;

        4)
            IFS= read -r -p "Wallet name: " name || break
            ask_password || break
            run_secret unlock "$name"
            ;;

        5)
            IFS= read -r -p "Wallet name: " name || break
            IFS= read -r -p "Backup name: " target || break
            ask_password || break
            run_secret backup "$name" "$target"
            ;;

        6)
            IFS= read -r -p "Backup name: " name || break
            IFS= read -r -p "New wallet name: " target || break
            ask_password || break
            run_secret restore "$name" "$target"
            ;;

        7)
            IFS= read -r -p "Wallet name: " name || break
            node "$ROOT/cli.mjs" balance "$name"
            ;;

        8)
            IFS= read -r -p "Wallet name: " name || break
            IFS= read -r -p "Recipient address: " target || break
            IFS= read -r -p "Amount in GEN: " amount || break
            IFS= read -r -p "Fee in GEN: " fee || break

            echo "Recipient: $target"
            echo "Amount: $amount GEN"
            echo "Fee: $fee GEN"

            IFS= read -r -p "Type SIGN to prepare: " approval || break

            if [[ "$approval" != "SIGN" ]]; then
                echo "Payment cancelled"
                continue
            fi

            ask_password || break

            run_secret prepare "$name" "$target" "$amount" "$fee"
            ;;

        9)
            IFS= read -r -p "Wallet name: " name || break
            IFS= read -r -p "Payment nonce: " nonce || break

            if node "$ROOT/cli.mjs" payment "$name" "$nonce"; then

                IFS= read -r -p "Type SEND to broadcast: " approval || break

                if [[ "$approval" == "SEND" ]]; then
                    node "$ROOT/cli.mjs" broadcast "$name" "$nonce"
                else
                    echo "Broadcast cancelled"
                fi
            fi
            ;;

        10)
            IFS= read -r -p "Wallet name: " name || break
            IFS= read -r -p "Payment nonce: " nonce || break

            node "$ROOT/cli.mjs" payment "$name" "$nonce"
            ;;

        0)
            unset password confirmation
            echo "GENESIS WALLET CLOSED"
            exit 0
            ;;

        *)
            echo "Invalid option"
            ;;

    esac

    echo
    IFS= read -r -p "Press Enter to continue..." ignored || break

done

unset password confirmation
