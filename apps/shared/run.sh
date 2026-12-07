#!/usr/bin/env bash
set -euo pipefail
umask 077
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  set +u
  . "$HOME/.nvm/nvm.sh"
  set -u
fi
cd "$HOME/genesis-app-engine-v0.1.2" || { echo 'Install the GENESIS engine first.' >&2; exit 2; }
case "${1:-}" in
  check) exec npm run check ;;
  once) exec bash start.sh "$HOME/.genesis-app-ledger-v1" --once ;;
  continuous) exec bash start.sh "$HOME/.genesis-app-ledger-v1" ;;
  *) echo 'Unknown action' >&2; exit 2 ;;
esac
