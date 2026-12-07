#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
STATE="${1:-$HOME/.genesis-node-alpha}"
if [ "$STATE" = --once ]; then STATE="$HOME/.genesis-node-alpha"; set -- "$STATE" --once; fi
MODE="${2:-}"
if [ "$#" -gt 2 ] || { [ -n "$MODE" ] && [ "$MODE" != --once ]; }; then echo 'Usage: bash start.sh [STATE] [--once]' >&2; exit 2; fi
command -v flock >/dev/null
node -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<26||(a===26&&b<13)){console.error("Node.js >=26.13.0 required");process.exit(1)}'
STATE="$(realpath -m "$STATE")"
if [ ! -e "$STATE" ]; then
    mkdir -m 700 "$STATE"
    cp genesis-v4-testnet-genesis.json "$STATE/genesis.json"
    mkdir -m 700 "$STATE/ledger"
fi
test -d "$STATE/ledger"
test ! -L "$STATE/ledger"
test -s "$STATE/genesis.json"
test ! -L "$STATE/genesis.json"
test ! -L "$STATE/run.lock"
echo 'GENESIS NODE v0.1.2-alpha — controlled testnet reader'
args=("$PWD/direct-vps-peer-1796570129.json" "$STATE")
if [ "$MODE" = --once ]; then args+=(--once); fi
exec flock -n -E 75 -F "$STATE/run.lock" node live-internet-sync.mjs "${args[@]}"
